/** @fileoverview Derived public label columns and empty-selector EPA dictionary mappings. */
import type { Table } from './sdwis-contracts.js';

type LabelColumn = readonly [column: string, valueType: string];
type DiagnosticSelector = readonly [selector: string, valueType: string];

/** Code columns whose EPA descriptions are supplied with facts and staged schemas. */
export const labelColumns: Partial<Record<Table, readonly LabelColumn[]>> = {
  violation: [
    ['contaminant_code', 'CONTAMINANT_CODE'],
    ['violation_code', 'VIOLATION_CODE'],
    ['violation_category_code', 'VIOLATION_CATEGORY_CODE'],
    ['compliance_status_code', 'COMPLIANCE_STATUS_CODE'],
    ['rule_code', 'RULE_CODE'],
  ],
  enforcement_action: [
    ['enforcement_action_type_code', 'ENFORCEMENT_ACTION_TYPE_CODE'],
    ['originator_code', 'ORIGINATOR_CODE'],
  ],
  water_system_facility: [['facility_type_code', 'FACILITY_TYPE_CODE']],
  treatment: [
    ['treatment_objective_code', 'TREATMENT_OBJECTIVE_CODE'],
    ['treatment_process_code', 'TREATMENT_PROCESS_CODE'],
  ],
  lcr_sample_result: [['contaminant_code', 'CONTAMINANT_CODE']],
};

const systemDiagnosticSelectors: readonly DiagnosticSelector[] = [
  ['system_type', 'PWS_TYPE_CODE'],
  ['source', 'PRIMARY_SOURCE_CODE'],
];

/** Open code selectors checked against live EPA dictionaries only on exhausted empty results. */
export const diagnosticSelectors: Partial<Record<Table, readonly DiagnosticSelector[]>> = {
  water_system: systemDiagnosticSelectors,
  violation: [
    ['contaminant', 'CONTAMINANT_CODE'],
    ['category', 'VIOLATION_CATEGORY_CODE'],
    ['compliance_status', 'COMPLIANCE_STATUS_CODE'],
    ...systemDiagnosticSelectors,
  ],
  enforcement_action: [
    ['action_type', 'ENFORCEMENT_ACTION_TYPE_CODE'],
    ['originator', 'ORIGINATOR_CODE'],
    ...systemDiagnosticSelectors,
  ],
  lcr_sample_result: systemDiagnosticSelectors,
};

/** Derive the public description key from its matching public code key. */
export function labelField(column: string): string {
  return column.replace(/_code$/, '_label');
}
