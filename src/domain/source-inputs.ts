/**
 * @fileoverview Shared drinking-water selector normalization and input contracts.
 * @module domain/source-inputs
 */
import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { inlineLimit } from './inline-limit.js';
import { calendarDate } from './sdwis-contracts.js';

/** Unicode uppercasing can expand raw characters into ASCII; normalized length remains runtime-validated. */
const rawPwsid =
  '(?:[A-Za-z0-9]{9}|(?=[A-Za-z0-9]{0,8}[^\\x00-\\x7f])(?:(?!\\s)[A-Za-z0-9\\u0080-\\uffff]){1,9})';
/** Raw formats advertise existing normalization; semantic errors remain invalid_selector. */
const optionalPwsidPattern = `^\\s*(?:${rawPwsid}\\s*)?(?![\\s\\S])`;
const datePattern =
  '^\\s*(?:[0-9]{4}-[0-9]{2}-[0-9]{2}(?: [0-9]{2}:[0-9]{2}:[0-9]{2})?\\s*)?(?![\\s\\S])';
/** Required IDs reject control characters before trimming, unlike optional selectors. */
export const requiredPwsid = z.string().meta({
  pattern: `^[^\\S\\x00-\\x1f\\x7f]*${rawPwsid}[^\\S\\x00-\\x1f\\x7f]*(?![\\s\\S])`,
});

/** Optional strings treat blank client-form values as unset. */
export function optionalText(description: string) {
  return z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim() || undefined : value),
      z.string().optional(),
    )
    .describe(description);
}
/** Optional PWSID selector with semantic validation in normalizeSelectors. */
export function optionalSystemId(description: string) {
  return optionalText(description).meta({ pattern: optionalPwsidPattern });
}
/** Shared paging selectors; the effective inline cap is applied by the producer. */
export const pagingFields = {
  cursor: optionalText(
    'Opaque continuation from this tool; retain exactly the original selectors.',
  ),
  limit: inlineLimit,
};
/** Geographic membership selectors, resolved before querying fact tables. */
export const geographyFields = {
  pwsid: optionalSystemId(
    'Exact nine-character alphanumeric PWSID from sdwis_search_water_systems; numeric tribal prefixes and alphabetic suffixes are valid.',
  ),
  state: optionalText(
    'Reported WATER_SYSTEM legal-entity postal state or territory name/code; not a physical service boundary.',
  ),
  county: optionalText(
    'County served, requiring state; terminal County is ignored for matching, never inferred from operator address.',
  ),
};
/** Shared WATER_SYSTEM cohort selectors for discovery and state-mode violation membership. */
export const systemFilterKeys = [
  'system_type',
  'population_min',
  'population_max',
  'source',
  'school_or_daycare',
] as const;
/** True when any WATER_SYSTEM cohort selector is supplied (including false or 0). */
export function hasSystemFilter(input: Record<string, unknown>): boolean {
  return systemFilterKeys.some((key) => input[key] !== undefined);
}
/** Shared WATER_SYSTEM cohort selector schemas; optional scope prefixes each field description. */
export function systemFilterFields(scope = '') {
  const prefix = scope ? `${scope}: ` : '';
  return {
    school_or_daycare: z
      .boolean()
      .optional()
      .describe(
        `${prefix}Exact reported school/daycare indicator: true selects Y and false N; unknown source indicators match neither.`,
      ),
    population_min: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(`${prefix}Inclusive minimum reported population.`),
    population_max: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        `${prefix}Inclusive maximum reported population; unknown populations do not match.`,
      ),
    source: optionalText(`${prefix}Exact PRIMARY_SOURCE_CODE: GW, GWP, SW, SWP, GU or GUP.`),
    system_type: optionalText(`${prefix}Exact system type such as CWS, NTNCWS or TNCWS.`),
  };
}
/** Analytical interval selectors use inclusive source calendar-date overlap. */
export const dateFields = {
  date_from: optionalText(
    'Inclusive YYYY-MM-DD or YYYY-MM-DD HH:mm:ss lower date, normalized to its calendar day; violations/LCR require known endpoints to establish period overlap, actions use enforcement date and UCMR collection date.',
  ).meta({ pattern: datePattern }),
  date_to: optionalText(
    'Inclusive YYYY-MM-DD or YYYY-MM-DD HH:mm:ss upper date, normalized to its calendar day; either known period endpoint can establish overlap, while indeterminate overlap is excluded and reported.',
  ).meta({ pattern: datePattern }),
};
const stateNames =
  'Alabama:AL|Alaska:AK|Arizona:AZ|Arkansas:AR|California:CA|Colorado:CO|Connecticut:CT|Delaware:DE|District of Columbia:DC|Florida:FL|Georgia:GA|Hawaii:HI|Idaho:ID|Illinois:IL|Indiana:IN|Iowa:IA|Kansas:KS|Kentucky:KY|Louisiana:LA|Maine:ME|Maryland:MD|Massachusetts:MA|Michigan:MI|Minnesota:MN|Mississippi:MS|Missouri:MO|Montana:MT|Nebraska:NE|Nevada:NV|New Hampshire:NH|New Jersey:NJ|New Mexico:NM|New York:NY|North Carolina:NC|North Dakota:ND|Ohio:OH|Oklahoma:OK|Oregon:OR|Pennsylvania:PA|Rhode Island:RI|South Carolina:SC|South Dakota:SD|Tennessee:TN|Texas:TX|Utah:UT|Vermont:VT|Virginia:VA|Washington:WA|West Virginia:WV|Wisconsin:WI|Wyoming:WY|American Samoa:AS|Guam:GU|Northern Mariana Islands:MP|Puerto Rico:PR|Virgin Islands:VI|United States Virgin Islands:VI|Federated States of Micronesia:FM|Marshall Islands:MH|Palau:PW';
const states = new Map<string, string>();
for (const entry of stateNames.split('|')) {
  const [name, code] = entry.split(':');
  if (name && code) {
    states.set(name.toUpperCase(), code);
    states.set(code, code);
  }
}
/** Normalize a complete state/territory name or postal abbreviation. */
function normalizeState(value: string): string {
  const state = states.get(value.trim().toUpperCase());
  if (!state) throw validationError('Unknown state or territory.', { reason: 'invalid_selector' });
  return state;
}
/** The selection a continuation binds: every defined input except paging and capability fields. */
export function selectionFilters(input: Record<string, unknown>): Record<string, unknown> {
  const result = { ...input };
  for (const name of ['cursor', 'limit', 'stage_max_rows', 'canvas_id']) delete result[name];
  for (const [name, value] of Object.entries(result)) if (value === undefined) delete result[name];
  return result;
}
/** Normalize selectors; literal name, county, facility-ID and action-code punctuation is filtered locally. */
export function normalizeSelectors(input: Record<string, unknown>): Record<string, unknown> {
  const result = { ...input };
  for (const [key, value] of Object.entries(result))
    if (typeof value === 'string') {
      if (
        Array.from(value).some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ) ||
        (!['name_contains', 'county', 'action_type', 'facility_id'].includes(key) &&
          /[/\\?#%]/.test(value))
      )
        throw validationError('Selector contains path or control characters.', {
          reason: 'invalid_selector',
        });
      result[key] = value.trim();
    }
  for (const field of ['pwsid', 'seller_pwsid']) {
    const value = result[field];
    if (typeof value === 'string') {
      const id = value.toUpperCase();
      if (!/^[A-Z0-9]{9}$/.test(id))
        throw validationError(
          `${field === 'pwsid' ? 'PWSID' : 'Seller PWSID'} must contain nine letters or digits.`,
          { reason: 'invalid_selector' },
        );
      result[field] = id;
    }
  }
  if (typeof result.state === 'string') {
    result.state = normalizeState(result.state);
    result.state_basis = 'reported_legal_entity';
  }
  if (result.county && !result.state)
    throw validationError('County requires a reported legal-entity state selector.', {
      reason: 'invalid_selector',
    });
  if (typeof result.county === 'string')
    result.county = result.county.replace(/ County$/i, '').toUpperCase();
  for (const key of ['date_from', 'date_to'])
    if (typeof result[key] === 'string') {
      try {
        result[key] = calendarDate(result[key]);
      } catch {
        throw validationError('Dates must be real YYYY-MM-DD calendar dates.', {
          reason: 'invalid_selector',
        });
      }
    }
  if (
    typeof result.date_from === 'string' &&
    typeof result.date_to === 'string' &&
    result.date_from > result.date_to
  )
    throw validationError('date_from must not follow date_to.', { reason: 'invalid_selector' });
  if (
    typeof result.population_min === 'number' &&
    typeof result.population_max === 'number' &&
    result.population_min > result.population_max
  )
    throw validationError('population_min must not exceed population_max.', {
      reason: 'invalid_selector',
    });
  for (const key of [
    'contaminant',
    'category',
    'compliance_status',
    'action_type',
    'originator',
    'source',
    'system_type',
    'primacy_agency',
    'pwsid_prefix',
  ])
    if (typeof result[key] === 'string') result[key] = result[key].toUpperCase();
  return result;
}
