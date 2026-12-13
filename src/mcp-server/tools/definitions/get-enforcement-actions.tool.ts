/**
 * @fileoverview Retrieve enforcement actions separately from composite-key associations.
 * @module mcp-server/tools/definitions/get-enforcement-actions
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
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

/** Read public enforcement source text and explicitly paged association rows. */
export const getEnforcementActionsTool = tool('sdwis_get_enforcement_actions', {
  description:
    'Retrieve reported enforcement actions for a public water system or reported legal-entity state, optionally narrowed by county served and state-mode system filters (system_type, population_min, population_max, source, school_or_daycare; actions without violation_id only, all activities included). Provide pwsid or state for actions. section actions returns source action codes, originator, calendar date and untrusted source comments; it does not imply every record is a federal order or monetary penalty. section associations and violation_id require pwsid and preserve any supplied geographic intersection. Associations page composite PWSID/violation/action keys and snapshot-quarter fields separately. Cold EPA association reads (section associations or violation_id) can take minutes and exceed the 45-second work budget, though retrying later can succeed; for direct action lookup without reading associations, match latest_enforcement_id or rtc_enforcement_id from sdwis_get_violations against section actions without violation_id. Date filters mean inclusive enforcement date and apply only to actions. Set stage true for a bounded analytical partition.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    ...geographyFields,
    ...systemFilterFields('Actions state mode only'),
    section: z
      .enum(['actions', 'associations'])
      .default('actions')
      .describe(
        'Actions by default; associations has independent paging and does not accept action/date predicates.',
      ),
    violation_id: optionalText(
      'Exact violation_id returned by sdwis_get_violations; always joined together with PWSID.',
    ),
    ...dateFields,
    ...pagingFields,
    action_type: optionalText(
      'Exact case-insensitive enforcement-action type code, such as SFJ, SO+, or EF/; actions section only.',
    ),
    originator: optionalText(
      'Exact case-insensitive originator code, such as F, H, R, or S. Actions section only.',
    ),
    stage: z
      .boolean()
      .default(false)
      .describe('Stage a bounded source partition with enabled DataCanvas.'),
    canvas_id: CanvasIdSchema.optional().describe(
      'Canvas from an earlier staged result to add this partition to, including its continuation pages; requires stage true. Omitting it starts a new canvas.',
    ),
    stage_max_rows: z
      .number()
      .int()
      .positive()
      .default(5000)
      .describe('Partition row request; above the effective cap 25000 is clamped with a notice.'),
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
      when: 'PWSID/state is missing, associations or violation_id lack pwsid, or selectors are incompatible with the section or mode.',
      recovery:
        'Use sdwis_list_reference to check identifiers and dataset-specific selectors, then retry the source tool.',
    },
    {
      reason: 'cursor_invalid',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Continuation expired or changed selectors.',
      recovery:
        'Repeat the same source tool with the original filters and omit cursor to begin again.',
    },
    {
      reason: 'source_changed',
      code: JsonRpcErrorCode.Conflict,
      thrownBy: 'service',
      when: 'EPA source metadata changed during retrieval.',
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
      recovery:
        'EPA can take minutes to answer association reads; retrying the same call later can succeed. Violation rows from sdwis_get_violations already expose latest_enforcement_id and rtc_enforcement_id for direct lookup with section actions without violation_id.',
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
      when: 'The fixed EPA endpoint rejected the request or the action or association schema changed.',
      recovery:
        'Retry the source tool later; the EPA response no longer matches the verified table contract.',
    },
    {
      reason: 'upstream_paging_changed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      when: 'EPA pages repeat without progress.',
      recovery:
        'Repeat the source tool without cursor or narrow the selection while EPA paging is unstable.',
    },
    {
      reason: 'canvas_disabled',
      code: JsonRpcErrorCode.ConfigurationError,
      thrownBy: 'service',
      when: 'Staging requested without an initialized canvas.',
      recovery:
        'Use the source tool without stage, or run the npm or Docker server with CANVAS_PROVIDER_TYPE=duckdb.',
    },
  ],
  handler(input, ctx) {
    if (hasSystemFilter(input)) {
      if (input.section !== 'actions' || input.violation_id)
        throw ctx.fail(
          'invalid_selector',
          'system_type, population_min, population_max, source and school_or_daycare apply only to section actions without violation_id in state mode.',
        );
      if (!input.state || input.pwsid)
        throw ctx.fail(
          'invalid_selector',
          'system_type, population_min, population_max, source and school_or_daycare apply only to state mode (provide state without pwsid).',
        );
    }
    if (!input.pwsid && !input.state)
      throw ctx.fail('invalid_selector', 'Provide pwsid or state for actions.');
    if (!input.pwsid && (input.section === 'associations' || input.violation_id))
      throw ctx.fail('invalid_selector', 'section associations and violation_id require pwsid.');
    if (
      input.section === 'associations' &&
      (input.date_from || input.date_to || input.action_type || input.originator)
    )
      throw ctx.fail(
        'invalid_selector',
        'Association paging accepts violation_id but action/date predicates require section actions.',
      );
    if (
      input.population_min !== undefined &&
      input.population_max !== undefined &&
      input.population_min > input.population_max
    )
      throw ctx.fail('invalid_selector', 'population_min must not exceed population_max.');
    return produceSource(
      'sdwis_get_enforcement_actions',
      input.section === 'actions' ? 'enforcement_action' : 'violation_enf_assoc',
      input,
      ctx,
    );
  },
  format: formatSource,
});
