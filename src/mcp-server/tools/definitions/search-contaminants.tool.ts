/**
 * @fileoverview Keep violation, LCR and UCMR occurrence namespaces distinct.
 * @module mcp-server/tools/definitions/search-contaminants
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
import { produceSource, produceUcmr } from '@/services/sdwis/drinking-water-service.js';

/** Retrieve one explicitly selected contaminant evidence dataset. */
export const searchContaminantsTool = tool('sdwis_search_contaminants', {
  description:
    'Retrieve SDWIS violations, Lead and Copper Rule summaries or UCMR 5 occurrence measurements by explicitly choosing dataset. Lead/arsenic/nitrate/TTHM aliases in violations resolve to SDWIS codes, and violation rows include primary_source_code and pws_type_code as repeated water-system attributes from EPA DMAP, not properties of the violation; LCR lead/copper resolve to PB90/CU90 summaries, which are not individual household samples. UCMR PFAS covers 29 analytes and lithium is separate; censored values remain unknown below reporting limits. System filters (system_type, population_min, population_max, source, school_or_daycare) apply only to dataset violations or lcr in state mode (state without pwsid, all activities included); ZIP and detected_only apply only to UCMR. Dates select compliance periods, LCR sample periods or UCMR collection dates respectively. Stage analytical partitions only when DataCanvas is enabled and retain all continuations.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    dataset: z
      .enum(['violations', 'lcr', 'ucmr5'])
      .describe(
        'Evidence source: violations for SDWA violations, lcr for lead/copper summaries, ucmr5 for occurrence measurements; provide pwsid or state, or zip alone for ucmr5.',
      ),
    ...geographyFields,
    ...systemFilterFields('Violations and LCR state mode only'),
    ...dateFields,
    ...pagingFields,
    zip: optionalText(
      'Five-digit UCMR service-membership ZIP, not sample location; UCMR only.',
    ).meta({ pattern: '^\\s*(?:[0-9]{5}\\s*)?(?![\\s\\S])' }),
    contaminant: optionalText(
      'Exact case-insensitive dataset-specific code, analyte, or supported alias. For violations, lead selects 1030 and Lead and Copper Rule code 5000, including copper/monitoring records. Use dataset ucmr5 for analytes such as PFOA or for the PFAS family.',
    ),
    detected_only: z
      .boolean()
      .optional()
      .describe(
        'UCMR only: true requires sign = with a numeric value; censored results are never zero.',
      ),
    stage: z
      .boolean()
      .default(false)
      .describe('Stage a bounded analytical partition with enabled DataCanvas.'),
    canvas_id: CanvasIdSchema.optional().describe(
      'Canvas from an earlier staged result to add this partition to, including its continuation pages; requires stage true. Omitting it starts a new canvas.',
    ),
    stage_max_rows: z
      .number()
      .int()
      .positive()
      .default(5000)
      .describe(
        'Requested source partition size, clamped above the effective maximum 25000 with a notice.',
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
      when: 'Required scope missing or selectors are incompatible with the dataset or mode.',
      recovery:
        'Use sdwis_list_reference to check identifiers and dataset-specific selectors, then retry the source tool.',
    },
    {
      reason: 'unknown_contaminant',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'An exact code or analyte cannot be resolved.',
      recovery:
        'Use sdwis_list_reference with topic contaminants to choose an exact code or analyte.',
    },
    {
      reason: 'cursor_invalid',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Cursor expired or selected filters changed.',
      recovery:
        'Repeat the same source tool with the original filters and omit cursor to begin again.',
    },
    {
      reason: 'source_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'Archive revision or DMAP metadata changed.',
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
      when: 'The EPA endpoint returned HTTP 408, source work exceeded the 45-second budget, or UCMR archive acquisition exceeded the 180-second ceiling.',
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
      when: 'A fixed EPA endpoint rejected the request or EPA rows fail verified table or predicate contracts.',
      recovery:
        'Retry the source tool later; the EPA response no longer matches the verified table contract.',
    },
    {
      reason: 'upstream_paging_changed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'EPA pages repeat without source progress.',
      recovery:
        'Repeat the source tool without cursor or narrow the selection while EPA paging is unstable.',
    },
    {
      reason: 'dataset_changed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'UCMR archive exceeds its verified publication schema or size.',
      recovery:
        'Use sdwis_list_reference with topic coverage for the supported UCMR publication, then retry after the parser is updated.',
    },
    {
      reason: 'dataset_loading',
      code: JsonRpcErrorCode.ServiceUnavailable,
      retryable: true,
      thrownBy: 'service',
      when: 'Another live caller owns an archive acquisition beyond this caller deadline.',
      recovery:
        'Retry sdwis_search_contaminants after the current UCMR archive acquisition finishes, using a longer client timeout.',
    },
    {
      reason: 'canvas_disabled',
      code: JsonRpcErrorCode.ConfigurationError,
      thrownBy: 'service',
      when: 'No real staging service is configured.',
      recovery:
        'Use the source tool without stage, or run the npm or Docker server with CANVAS_PROVIDER_TYPE=duckdb.',
    },
  ],
  handler(input, ctx) {
    if (!input.pwsid && !input.state && !(input.dataset === 'ucmr5' && input.zip))
      throw ctx.fail('invalid_selector', 'Provide pwsid or state, or zip for dataset ucmr5.');
    if (input.canvas_id && !input.stage)
      throw ctx.fail('invalid_selector', 'canvas_id requires stage true.');
    if (input.dataset !== 'ucmr5' && (input.zip !== undefined || input.detected_only !== undefined))
      throw ctx.fail('invalid_selector', 'zip and detected_only belong to dataset ucmr5 only.');
    if (hasSystemFilter(input)) {
      if (input.dataset === 'ucmr5')
        throw ctx.fail(
          'invalid_selector',
          'system_type, population_min, population_max, source and school_or_daycare belong to dataset violations or lcr in state mode only.',
        );
      if (!input.state || input.pwsid)
        throw ctx.fail(
          'invalid_selector',
          'system_type, population_min, population_max, source and school_or_daycare apply only to state mode (provide state without pwsid).',
        );
    }
    if (
      input.population_min !== undefined &&
      input.population_max !== undefined &&
      input.population_min > input.population_max
    )
      throw ctx.fail('invalid_selector', 'population_min must not exceed population_max.');
    if (input.zip && !/^\d{5}$/.test(input.zip))
      throw ctx.fail('invalid_selector', 'ZIP must contain exactly five digits.');
    if (input.dataset === 'ucmr5') return produceUcmr({ ...input, dataset: 'ucmr5' }, ctx);
    const contaminant = resolveContaminant(input.contaminant, input.dataset);
    return produceSource(
      'sdwis_search_contaminants',
      input.dataset === 'lcr' ? 'lcr_sample_result' : 'violation',
      { ...input, ...(contaminant ? { contaminant } : {}) },
      ctx,
    );
  },
  format: formatSource,
});
