/**
 * @fileoverview Reviewed drinking-water terminology, source coverage and exact aliases.
 * @module domain/reference
 */
import { config } from '@cyanheads/mcp-ts-core/config';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { PublicRow } from './sdwis-contracts.js';

const contaminantAliases = {
  lcr: new Map([
    ['LEAD', 'PB90'],
    ['COPPER', 'CU90'],
    ['PB90', 'PB90'],
    ['CU90', 'CU90'],
  ]),
  violations: new Map([
    ['LEAD', '1030,5000'],
    ['ARSENIC', '1005'],
    ['NITRATE', '1040'],
    ['TTHM', '2950'],
  ]),
};
/** Exact SDWIS aliases; LCR summary namespaces are deliberately separate. */
export function resolveContaminant(
  value: string | undefined,
  mode: 'violations' | 'lcr',
): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toUpperCase();
  const resolved = contaminantAliases[mode].get(normalized);
  if (resolved) return resolved;
  if (mode === 'violations' && /^[A-Z0-9]{4}$/.test(normalized)) return normalized;
  throw validationError(
    'Contaminant requires an exact code or a supported alias in the selected namespace.',
    { reason: 'unknown_contaminant' },
  );
}
/** Reference topics which query the public EPA dictionary rather than bundled terminology. */
export const dynamicReferenceTypes = new Map([
  ['contaminants', 'CONTAMINANT_CODE'],
  ['violation_types', 'VIOLATION_CODE'],
  ['enforcement_types', 'ENFORCEMENT_ACTION_TYPE_CODE'],
  ['treatment', 'TREATMENT_PROCESS_CODE'],
  ['service_areas', 'SERVICE_AREA_TYPE_CODE'],
]);
const sdwisDownloadSummaryUrl = 'https://echo.epa.gov/tools/data-downloads/sdwis-download-summary';
const systemTypesUrl = 'https://www.epa.gov/dwreginfo/information-about-public-water-systems';
const sourcesUrl = 'https://www.epa.gov/enviro/envirofacts-data-service-api';
const standardsUrl =
  'https://www.epa.gov/ground-water-and-drinking-water/national-primary-drinking-water-regulations';
const ucmrRuleUrl = 'https://www.epa.gov/dwucmr/fifth-unregulated-contaminant-monitoring-rule';
const ucmrLithiumLabel = 'Lithium occurrence, separate from PFAS.';

/** Reviewed provenance emitted for bundled reference topics across initial and cursor pages. */
export interface BundledReferenceProvenance {
  caveats: string[];
  consistency: 'bundled_reference';
  published_release: string;
  source: string;
  url: string;
}
/** Bundled reference rows paired with their topic-specific reviewed provenance. */
export interface BundledReference {
  provenance: BundledReferenceProvenance;
  rows: PublicRow[];
}
function bundledProvenance(url: string): BundledReferenceProvenance {
  return {
    source: 'epa-drinking-water-mcp-server bundled reference',
    url,
    published_release: config.mcpServerVersion,
    consistency: 'bundled_reference',
    caveats: [],
  };
}
/** Build the UCMR 5 contaminants reference rows before or after archive acquisition. */
export function ucmrReferenceCatalog(names?: readonly string[], url?: string): PublicRow[] {
  if (!names?.length)
    return [
      {
        namespace: 'UCMR5',
        code: 'PFAS',
        label:
          '29 PFAS analytes; exact archive analyte spellings become available after the first sdwis_search_contaminants call with dataset ucmr5.',
        source: ucmrRuleUrl,
      },
      {
        namespace: 'UCMR5',
        code: 'lithium',
        label: ucmrLithiumLabel,
        source: ucmrRuleUrl,
      },
    ];
  const source = url ?? ucmrRuleUrl;
  return [
    {
      namespace: 'UCMR5',
      code: 'PFAS',
      label:
        '29 PFAS analytes; use PFAS for the full family or an exact archive analyte spelling listed in this catalog.',
      source: ucmrRuleUrl,
    },
    ...names.map((name) => ({
      namespace: 'UCMR5',
      code: name,
      label: name.toLowerCase() === 'lithium' ? ucmrLithiumLabel : name,
      source,
    })),
  ];
}
/** Small reviewed reference, never interpreted as a historical exceedance classifier. */
export function bundledReference(topic: string): BundledReference {
  switch (topic) {
    case 'identifiers':
      return {
        provenance: bundledProvenance(sdwisDownloadSummaryUrl),
        rows: [
          {
            code: 'PWSID',
            namespace: 'SDWIS',
            label:
              'Nine alphanumeric characters, including numeric tribal prefixes and alphabetic suffixes.',
            source: sdwisDownloadSummaryUrl,
          },
          {
            code: 'state',
            namespace: 'WATER_SYSTEM',
            label:
              'Reported legal-entity USPS state; not a complete physical service boundary. County matching intersects reported state with service membership.',
            source: sdwisDownloadSummaryUrl,
          },
          {
            code: 'PB90/CU90',
            namespace: 'LCR',
            label:
              'Lead/copper summaries; not individual household samples. Copper 1022 means COPPER, FREE and is not CU90.',
            source: sdwisDownloadSummaryUrl,
          },
        ],
      };
    case 'system_types':
      return {
        provenance: bundledProvenance(systemTypesUrl),
        rows: [
          {
            code: 'CWS',
            namespace: 'PWS_TYPE_CODE',
            label: 'Community water system',
            source: systemTypesUrl,
          },
          {
            code: 'NTNCWS',
            namespace: 'PWS_TYPE_CODE',
            label: 'Non-transient non-community water system',
            source: systemTypesUrl,
          },
          {
            code: 'TNCWS',
            namespace: 'PWS_TYPE_CODE',
            label: 'Transient non-community water system',
            source: systemTypesUrl,
          },
        ],
      };
    case 'sources':
      return {
        provenance: bundledProvenance(sourcesUrl),
        rows: [
          {
            code: 'SDWIS',
            label: 'Quarterly reported inventory, violations, enforcement and LCR summaries.',
            source: sourcesUrl,
          },
          {
            code: 'UCMR5',
            label:
              'Final occurrence dataset released August 2026; principally monitoring during 2023–2025.',
            source:
              'https://www.epa.gov/dwucmr/fifth-unregulated-contaminant-monitoring-rule-data-finder',
          },
        ],
      };
    case 'coverage':
      return {
        provenance: bundledProvenance(sdwisDownloadSummaryUrl),
        rows: [
          {
            code: 'SDWIS',
            label:
              'SDWIS is a quarterly publication of reported records; missing or resolved historical records do not establish current compliance or water safety.',
            consistency: 'quarterly_non_atomic',
            source: sdwisDownloadSummaryUrl,
          },
          {
            code: 'UCMR5',
            label:
              'UCMR 5 occurrence results are not compliance monitoring; a missing result does not mean a contaminant is absent. MRL is a reporting threshold, not a health threshold. Monitoring participation is limited.',
            source:
              'https://www.epa.gov/dwucmr/occurrence-data-unregulated-contaminant-monitoring-rule',
          },
        ],
      };
    case 'standards':
      return {
        provenance: bundledProvenance(standardsUrl),
        rows: [
          {
            code: '1005',
            label: 'Arsenic',
            reference_type: 'mcl',
            value: 0.01,
            units: 'mg/L',
            effective_date: '2006-01-23',
            source: standardsUrl,
          },
          {
            code: '1005',
            label: 'Arsenic',
            reference_type: 'mclg',
            value: 0,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: '1040',
            label: 'Nitrate as nitrogen',
            reference_type: 'mcl',
            value: 10,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: '1040',
            label: 'Nitrate as nitrogen',
            reference_type: 'mclg',
            value: 10,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: '2950',
            label: 'Total trihalomethanes',
            reference_type: 'mcl',
            value: 0.08,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: 'CU90',
            label: 'Copper',
            reference_type: 'action_level',
            value: 1.3,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: 'CU90',
            label: 'Copper',
            reference_type: 'mclg',
            value: 1.3,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: 'PB90',
            label: 'Lead legacy LCR comparison reference; not a universal current threshold.',
            reference_type: 'action_level',
            value: 0.015,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: 'PB90',
            label: 'Lead',
            reference_type: 'mclg',
            value: 0,
            units: 'mg/L',
            effective_date: null,
            source: standardsUrl,
          },
          {
            code: 'PFAS',
            label:
              'Consult the current EPA PFAS rule and implementation pages; pending rule changes affect applicability. Do not infer compliance from UCMR occurrence results.',
            reference_type: 'rule_context',
            effective_date: null,
            source: 'https://www.epa.gov/sdwa/and-polyfluoroalkyl-substances-pfas',
          },
        ],
      };
    default:
      throw validationError('Unknown bundled reference topic.', { reason: 'invalid_selector' });
  }
}
