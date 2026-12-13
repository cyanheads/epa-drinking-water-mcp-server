/**
 * @fileoverview Retrieve historical SDWA violations without inferring compliance.
 * @module mcp-server/tools/definitions/get-violations
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { resolveContaminant } from '@/domain/reference.js';
import {
  dateFields,
  geographyFields,
  hasSystemFilter,
  optionalText,
  pagingFields,
  systemFilterFields,
} from '@/domain/source-inputs.js';
import { formatSource, sourceOutputShape } from '@/domain/source-output.js';
import { produceSource } from '@/services/sdwis/drinking-water-service.js';

/** Retrieve the selected published violation rows or stage a bounded partition. */
export const getViolationsTool = tool('sdwis_get_violations', {
  description:
    'Retrieve reported historical SDWA violations for a PWSID or reported legal-entity state, optionally narrowed by county, state-mode system filters (system_type, population_min, population_max, source, school_or_daycare; all activities included), contaminant, category or compliance flags. Violation rows include primary_source_code and pws_type_code as repeated water-system attributes from EPA DMAP, not properties of the violation. Dates mean inclusive compliance-period overlap, not sampling dates; either known endpoint can establish overlap, while indeterminate overlap is excluded and reported. Monitoring/reporting violations may have no measured concentration. Missing records do not establish current compliance or water safety. Set stage true to acquire a bounded analytical partition, retaining every continuation before drawing complete conclusions.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    ...geographyFields,
    ...systemFilterFields('State mode only'),
    ...dateFields,
    ...pagingFields,
    contaminant: optionalText(
      'Exact SDWIS contaminant code or lead, arsenic, nitrate, TTHM; lead selects 1030 and Lead and Copper Rule code 5000, including copper/monitoring records. For UCMR analytes or the PFAS family, use sdwis_search_contaminants with dataset ucmr5.',
    ),
    category: optionalText(
      'Exact case-insensitive violation-category code, such as MCL, MRDL, TT, MR, or Other.',
    ),
    health_based: z
      .boolean()
      .optional()
      .describe('Filter the source Y/N health-based indicator; unknown indicators are not false.'),
    compliance_status: optionalText(
      'Exact case-insensitive source compliance-status code, such as I, K, O, or R.',
    ),
    stage: z
      .boolean()
      .default(false)
      .describe('Acquire and stage a bounded source partition; requires enabled DataCanvas.'),
    canvas_id: CanvasIdSchema.optional().describe(
      'Canvas from an earlier staged result to add this partition to, including its continuation pages; requires stage true. Omitting it starts a new canvas.',
    ),
    stage_max_rows: z
      .number()
      .int()
      .positive()
      .default(5000)
      .describe(
        'Partition row request; above 25000 is clamped with a notice. Bounded upstream work per call still limits acquisition.',
      ),
  }),
  output: z.object(sourceOutputShape),
  errors: [
    {
      reason: 'selection_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      retryable: true,
      thrownBy: 'service',
      when: 'Live selections or retained source data reached the process capacity.',
      recovery:
        'Wait fifteen minutes for source selections to expire, then retry with narrower selectors.',
    },
    {
      reason: 'canvas_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      thrownBy: 'service',
      when: 'Canvas admission, operation queue, table or row capacity is full.',
      recovery:
        'Query staged tables with sdwis_dataframe_query, omit canvas_id for a new canvas, narrow the selection or lower stage_max_rows when full, or reuse a held canvas_id and wait for expiry on admission or queue limits.',
    },
    {
      reason: 'invalid_selector',
      code: JsonRpcErrorCode.ValidationError,
      when: 'PWSID/state missing or selectors are incompatible.',
      recovery:
        'Use sdwis_list_reference to check identifiers and dataset-specific selectors, then retry the source tool.',
    },
    {
      reason: 'unknown_contaminant',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Contaminant is not an exact supported alias or code.',
      recovery:
        'Use sdwis_list_reference with topic contaminants to choose an exact code or analyte.',
    },
    {
      reason: 'cursor_invalid',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Continuation expired or changed filters.',
      recovery:
        'Repeat the same source tool with the original filters and omit cursor to begin again.',
    },
    {
      reason: 'source_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'EPA metadata shifted within a retrieval.',
      recovery:
        'Repeat the same source tool without cursor to retrieve the newly published source revision.',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'EPA reports a server error or transport attempts are exhausted.',
      recovery: 'Retry the source tool later when the EPA endpoint is available.',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      retryable: true,
      thrownBy: 'service',
      when: 'The EPA endpoint returned HTTP 408 or source work exceeded the 45-second budget.',
      recovery: 'Retry the source tool with narrower selectors or try again later.',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      retryable: true,
      thrownBy: 'service',
      when: 'The EPA endpoint returned HTTP 429.',
      recovery: 'Wait before retrying the source tool and reduce concurrent calls.',
    },
    {
      reason: 'upstream_forbidden',
      code: JsonRpcErrorCode.Forbidden,
      thrownBy: 'service',
      when: 'The EPA endpoint refused the request with HTTP 403.',
      recovery: 'Check whether the EPA endpoint is accessible from this server before retrying.',
    },
    {
      reason: 'upstream_contract_changed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'The fixed EPA endpoint rejected the request or violation rows fail the verified public schema.',
      recovery:
        'Retry the source tool later; the EPA response no longer matches the verified table contract.',
    },
    {
      reason: 'upstream_paging_changed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'EPA source paging does not progress.',
      recovery:
        'Repeat the source tool without cursor or narrow the selection while EPA paging is unstable.',
    },
    {
      reason: 'canvas_disabled',
      code: JsonRpcErrorCode.ConfigurationError,
      thrownBy: 'service',
      when: 'Staging was requested without a real configured canvas.',
      recovery:
        'Use the source tool without stage, or run the npm or Docker server with CANVAS_PROVIDER_TYPE=duckdb.',
    },
  ],
  handler(input, ctx) {
    if (hasSystemFilter(input) && (!input.state || input.pwsid))
      throw ctx.fail(
        'invalid_selector',
        'system_type, population_min, population_max, source and school_or_daycare apply only to state mode (provide state without pwsid).',
      );
    if (!input.pwsid && !input.state) throw ctx.fail('invalid_selector', 'Provide pwsid or state.');
    if (
      input.population_min !== undefined &&
      input.population_max !== undefined &&
      input.population_min > input.population_max
    )
      throw ctx.fail('invalid_selector', 'population_min must not exceed population_max.');
    const contaminant = resolveContaminant(input.contaminant, 'violations');
    return produceSource(
      'sdwis_get_violations',
      'violation',
      { ...input, ...(contaminant ? { contaminant } : {}) },
      ctx,
    );
  },
  format: formatSource,
});
