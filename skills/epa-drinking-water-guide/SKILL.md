---
name: epa-drinking-water-guide
description: Investigate EPA water-system records and analyze contaminant evidence with sdwis_* tools. Use when tracing violations to enforcement or facilities, comparing scoped measurements, or joining staged partitions and UCMR companion tables without overstating coverage.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use this keyless server for public-system research and historical EPA evidence. A household tap-safety assessment, present compliance verdict, or inferred exceedance requires evidence this server does not supply.

## Identifiers

- Resolve a utility name through `sdwis_search_water_systems`; retain the returned PWSID for profile and evidence calls.
- Take `violation_id` from `sdwis_get_violations`, then keep its PWSID when retrieving related enforcement. Association rows connect composite PWSID/violation/action keys; bare IDs are not global keys. Violation rows also carry `latest_enforcement_id` and `rtc_enforcement_id`, which match `enforcement_id` in `sdwis_get_enforcement_actions` without reading the association table, plus nullable `primary_source_code` and `pws_type_code` as repeated water-system attributes from EPA DMAP (not properties of the violation).
- Resolve a SDWIS `facility_id` from treatment or violation rows through the facilities section of `sdwis_get_system_profile` for the same PWSID. SDWIS and UCMR facility identifiers are separate namespaces.
- Take canvas capabilities from explicit staging results and table names from `sdwis_dataframe_describe`. Retain the selection identity and partition metadata with each table.

## Gates

1. Establish the geographic meaning before selecting a cohort: reported legal-entity state, administrative jurisdiction and service membership answer different questions. None establishes a complete physical service boundary. Do not infer a utility serving an address from a ZIP match alone. State-mode system cohort filters (`system_type`, `population_min`, `population_max`, `source`, `school_or_daycare`, all activities included) apply to `sdwis_get_violations`, `sdwis_search_contaminants` (`dataset: "violations"` and `dataset: "lcr"`), and `sdwis_get_enforcement_actions` (`section: "actions"` without `violation_id`) and reuse cached geographic membership across those three queries.
2. Before reporting a complete count or an absent record, follow every source continuation with unchanged selectors, including empty membership checkpoints. Retrieval exhaustion and the current response's `source_complete` are different facts. Describe missing evidence as missing from the acquired EPA selection. When an exhausted empty SDWIS selection flags an open code absent from EPA's live dictionary (`action_type`, `system_type`, `source`, `contaminant`, `category`, `compliance_status`, or `originator`), keep codes open and case-insensitive; for `source` notices, note that `sdwis_list_reference` `topic: "sources"` lists datasets rather than `PRIMARY_SOURCE_CODE`.
3. For a staged comparison, verify `selection_coverage.chain_complete` for each intended selection and check SQL truncation separately. Coverage requires every source partition and required companion relation; it does not prove the query used them or that EPA paging was an atomic snapshot. On live SDWIS DMAP outputs and staged lineage, `provenance.violation_enf_assoc_quarter` reflects only `sdwis.violation_enf_assoc`'s `submissionyearquarter` and does not date other SDWIS DMAP tables (UCMR 5 reports `published_release` instead).
4. Do not replace a missing partition with an independent retrieval that happens to use the same filters. A new retrieval has its own selection identity. If a continuation expires or the source changes, restart the selection and keep the analyses separate.
5. Choose the denominator before filtering measurements. Detected-only results cannot provide a detection fraction over all measurements. Keep censored observations distinct from measured concentrations; never substitute zero or half the reporting limit in an average.
6. Inspect relation keys before joining. ZIP and additional-element relations can multiply occurrence rows; do not repair that multiplication with `DISTINCT`, which can discard genuine analytical replicates.

## Core chain

For a utility investigation, resolve the system, inspect its profile, and retrieve the relevant historical evidence. To trace a violation quickly, match `latest_enforcement_id` or `rtc_enforcement_id` from `sdwis_get_violations` against `section: "actions"` in `sdwis_get_enforcement_actions` for the same PWSID without passing `violation_id`. Cold EPA reads of the association table (`section: "associations"` or filtering actions by `violation_id`) can take minutes and exceed the 45-second work budget, though retrying later can succeed; use them when you need intermediate action links or snapshot-quarter fields beyond latest and return-to-compliance actions. An action date filter does not define the association selection.

When a treatment or violation references a facility, inspect that system's facilities section before attributing the record to a named source or treatment plant. A UCMR facility with a similar name or ID is not a verified cross-dataset match.

To trace a reported purchase, take the `seller_pwsid` from a buyer’s facility record or resolve the seller by name. Pass that ID as `seller_pwsid` to `sdwis_search_water_systems`. Use `activity: "all"` to include inactive buyer systems. The listing includes historical facility connections. Check each buyer’s own regulatory records before attributing a finding to it.

## Workflows

### Acquire an analytical selection

Staging is explicit: use `stage:true` on an analytical source call when DataCanvas is enabled. Inline results never spill automatically. Retain the returned `canvas_id`, then call `sdwis_dataframe_describe` for exact tables and columns before `sdwis_dataframe_query`. Pass the held capability when staging subsequent source partitions beside the first. Tables expire; MCPB supports inline EPA reads but cannot enable DataCanvas.

Follow source continuations to acquire further partitions. Inline previews can show only part of a staged table; read its other rows through SQL and query continuations. `phase:preview` has no preview cursor and does not indicate more source acquisition. Combine primary partition tables with `UNION ALL`, using the names from describe. A short preview does not measure the staged partition's size. Inspect selection coverage after acquisition and retain provenance with the result. Each canvas holds up to 250 tables and 250,000 staged rows; if `canvas_capacity_exhausted` triggers on table or row capacity (non-retryable on the same request), query already-staged tables with `sdwis_dataframe_query`, omit `canvas_id` to start a new canvas, narrow the selection or lower `stage_max_rows`, or drop a table when `sdwis_dataframe_drop` is enabled, splitting larger research questions into narrower, separately completed cohorts rather than presenting a partial aggregate as complete.

### Join UCMR companion evidence

Combine occurrence partitions before calculating measurement statistics. ZIP membership joins by PWSID and describes service membership, not sample location. Use a membership test such as `EXISTS` when filtering occurrences by ZIP so multiple memberships do not increase the measurement count.

Additional elements join on `(pwsid, facility_id, sample_point_id, sample_event_code)` and remain one-to-many. Inspect or aggregate those elements separately before attaching them to measurement summaries. Preserve distinct occurrence rows, including replicates; source identity includes more than the companion join key.

Use one read-only SQL statement over described tables. Follow query continuations to read retained results; those continuations do not acquire missing source partitions or recover rows omitted by query truncation. Narrow the SQL when truncation is reported.
