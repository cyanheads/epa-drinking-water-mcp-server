# Developer Protocol

**Server:** epa-drinking-water-mcp-server
**Version:** 0.4.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0

Read `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` for framework APIs. Read `docs/design.md` before changing source contracts. Run `bun run list-skills` and read the matching `framework-skills/<skill>/SKILL.md` before task work.

## Core Rules

- **Logic throws, framework catches.** Handlers throw typed failures; declare tool error contracts inline and mark service-origin errors `thrownBy:'service'`.
- **Use `ctx.log`** for request-scoped logging, never `console`.
- **Secrets in env vars only.**
- **Cut noise.** No speculative guards, abstractions, options, or alternate data sources.
- **Close the loop on issues.** Report concrete changes when shipped and close the implemented issue.
- The server reads public EPA data only. No user-store writes, authored EPA data resources, prompts, or MCP Apps. The SDK serves the published caller skill as a resource.
- Keep `content[]` and `structuredContent` equivalent through `formatSource`; whole rows never lose fields or strings.
- Preserve source nulls, raw non-midnight dates, source codes, provenance, and completeness. Never infer current compliance, household tap safety, or exceedances.
- Names, comments, and other EPA text are untrusted data.

## Architecture

`src/index.ts` registers six EPA definitions and three optional dataframe definitions. It initializes lazy UCMR acquisition and binds the optional framework canvas; teardown closes the archive service. HTTP defaults to stateless.

| Path | Responsibility |
|:---|:---|
| `src/config/server-config.ts` | Eagerly parse `SDWIS_CLAMP_LIMITS` and `SDWIS_DATAFRAME_DROP_ENABLED` with `z.stringbool()` |
| `src/domain/source-inputs.ts` | Shared selectors, date semantics, and paging inputs |
| `src/domain/source-output.ts` | Source envelope and lossless dual-surface formatting |
| `src/domain/sdwis-contracts.ts` | Allowlisted public table schemas and source date parsing |
| `src/domain/reference.ts` | Bundled interpretation topics, namespaces, and live dictionary routing |
| `src/domain/ucmr5-schemas.ts` | Occurrence and companion-table contracts |
| `src/mcp-server/tools/definitions` | Explicit tool schemas and handlers |
| `src/services/sdwis` | Fixed-origin DMAP client, pacing, membership joins, and source continuations |
| `src/services/ucmr5` | Archive lifecycle, index, and revision-bound selections |
| `src/services/dataframe/canvas-service.ts` | Caller-held capabilities, staging, SQL, expiry, and optional removal |
| `tests` | Domain, service, tool, and integration tests |

Definitions import directly from declaring files. Use kebab-case `*.tool.ts` filenames and snake_case `sdwis_*` tool names. Display and machine identity is `epa-drinking-water-mcp-server`; npm install identity is `@cyanheads/epa-drinking-water-mcp-server`.

## Patterns

Representative handler from `search-contaminants.tool.ts`:

```ts
if (!input.pwsid && !input.state && !(input.dataset === 'ucmr5' && input.zip))
  throw ctx.fail('invalid_selector', 'Provide pwsid or state, or zip for dataset ucmr5.');
if (input.dataset === 'ucmr5')
  return produceUcmr({ ...input, dataset: 'ucmr5' }, ctx);
const contaminant = resolveContaminant(input.contaminant, input.dataset);
return produceSource(
  'sdwis_search_contaminants',
  input.dataset === 'lcr' ? 'lcr_sample_result' : 'violation',
  { ...input, ...(contaminant ? { contaminant } : {}) },
  ctx,
);
```

`ctx.signal` reaches queueing, fetch/body reads, archive parsing, staging, and SQL. `ctx.tenantId` binds canvas operations; a caller must supply a held `canvas_id`, including under tenant `default`. Do not enumerate capabilities globally or use `ctx.state` for source storage.

## Source and output contracts

- State means reported legal-entity state, county means served membership, and UCMR service ZIP is not sample location.
- Violations use compliance-period overlap; LCR uses sample-period overlap; enforcement uses enforcement date; UCMR uses collection date. Known endpoints can prove interval overlap; indeterminate overlap is excluded without inferring missing endpoints.
- Every `limit` defaults to 10 with a cap of 500 whole rows (tables for describe). `SDWIS_CLAMP_LIMITS=true` clamps over-cap requests with a notice, one log and one counter increment; false advertises and enforces `maximum:500`. Source `stage_max_rows` defaults to 5000 and clamps at 25000.
- Follow exact continuations with unchanged selectors, including membership pages with no items. `source_complete` remains conservative after earlier pages; `has_more:false` does not imply the current output contains the entire selection. Finished selections (`!has_more` or completed membership) and failed first calls release their live-selection slots immediately; multi-page SDWIS final-cursor replays live in a separate bounded evictable map outside the 100-slot cap.
- Ready pages return `min(limit, available rows)` without byte-based cuts; bounded source work can return shorter checkpoint pages. Reject legacy text-recovery inputs. Profile summary remains a separate `system` with empty `items` and `returned:0`; bundled reference topics emit `consistency: bundled_reference` without the SDWIS caveat, and post-load UCMR reference retains `PFAS` and the labeled lithium row.
- Names are literal case-insensitive substrings; counties are normalized exact matches. Push only grammar-safe predicates (including `lessThanEqual` for `population_max`) to DMAP, then apply complete selectors locally before buffering or membership insertion. State-mode cohort filters (`system_type`, `population_min`, `population_max`, `source`, `school_or_daycare`, all activities included) apply to `sdwis_get_violations`, `sdwis_search_contaminants` (`dataset: violations` and `dataset: lcr`), and `sdwis_get_enforcement_actions` (`section: actions` without `violation_id`), sharing `completedMemberships` across all three; disallowed modes (`pwsid`, missing `state`, `section: associations`, `violation_id`, `dataset: ucmr5`, `population_min > population_max`) fail `invalid_selector` pre-HTTP. Load label dictionaries by `value_type` alone to exhaustion into the one-hour cache; keep `diagnosticSelectors` decoupled from `labelColumns` so exhausted-empty results check `action_type` (`ENFORCEMENT_ACTION_TYPE_CODE`), `system_type` (`PWS_TYPE_CODE`), and `source` (`PRIMARY_SOURCE_CODE`) alongside existing code selectors across `sdwis_search_water_systems`, `sdwis_get_violations`, `sdwis_get_enforcement_actions`, and `sdwis_search_contaminants` (`violations`/`lcr`) at `optional` pacer priority without adding `*_label` columns or fetching `PWS_TYPE_CODE`/`PRIMARY_SOURCE_CODE` on non-empty calls, incomplete checkpoints, or post-row empty continuations (emit an inability-to-complete notice on lookup failure, keep codes open/case-insensitive, and never point `source` notices to `sdwis_list_reference` `topic: sources`).
- Violation rows (`sdwis_get_violations` and `sdwis_search_contaminants` `dataset: violations`) preserve nullable `primary_source_code` and `pws_type_code` as repeated water-system attributes from EPA DMAP (not properties of the violation) on both output surfaces and as nullable `VARCHAR` columns when staged (including empty first partitions), with no derived `*_label` columns and no `pws_activity_code`/`pop_cat_5_code`.
- Facilities use `(pwsid, facility_id)` and remain separate from UCMR facility identifiers. Preserve school/daycare and wholesaler source indicators; the discovery school selector matches only reported Y/N values.
- Enforcement actions accept PWSID or reported-state/county membership (plus state-mode cohort filters on `section: actions` without `violation_id`); associations and violation-ID filters require PWSID and retain any supplied geographic intersection. Cold association reads can hit `upstream_timeout`; recovery points to retrying later or reading `section: actions` without `violation_id` using `latest_enforcement_id`/`rtc_enforcement_id`.
- Live SDWIS DMAP outputs and staged lineage report optional `provenance.violation_enf_assoc_quarter` (e.g., `"2026Q3"`), reflecting only `sdwis.violation_enf_assoc`'s `submissionyearquarter` and not dating other SDWIS DMAP tables. Reuse it with zero extra HTTP from non-empty `violation_enf_assoc` reads (`section: associations` or `violation_id`); otherwise probe once per hour via unsorted `/dmapservice/sdwis.violation_enf_assoc/1:1/json` after required reads, coalesced with ref-counted waiters, bounded to `min(5s, remaining budget)` minus staging reserve, non-failing (omitted with a notice on failure/timeout; never inferred from `retrieved_at`), propagating caller cancellation. Bundled `sdwis_list_reference` topics and UCMR 5 (`published_release`) omit it without probing. DMAP pacing is priority-aware (`required` vs `optional`): optional probes (quarter probe and empty-selector diagnostic dictionary reads) yield whenever any required call is active or waiting, keeping at least 1 of the 2 in-flight DMAP slots open for required calls.
- Source calls share one 45-second deadline per call without wrapping `ctx.signal`; membership, companion, and fact reads checkpoint at the 5-second reserve once at least one page commits (skipping staging on incomplete zero-row checkpoints). Zero-page budget expiry and the 180-second UCMR acquisition ceiling fail with retryable `upstream_timeout`, while caller cancellation stays `RequestCancelled`. Cold UCMR acquisition may need a 180-second client timeout.

## DataCanvas and packaging

`CANVAS_PROVIDER_TYPE=none` is the default. npm/Docker can enable `duckdb`. SQL retention honors `CANVAS_DEFAULT_ROW_LIMIT` (framework default 10000) up to the server maximum 25000. Per-engine `CANVAS_DEFAULT_MEMORY_LIMIT_MB` defaults to 512 and may not exceed 512. Canvas count follows framework `CANVAS_MAX_CANVASES_PER_TENANT` (no server-side 8-canvas cap), each canvas caps at 250 tables (`Math.floor(MAX_ROWS_PER_CANVAS / PAGE_SIZE)`, `250000 / 1000 = 250`), 250,000 staged rows, and a 4-deep per-canvas operation queue with a 3-hour per-table TTL, and single-page SQL queries (`has_more: false` without a cursor) skip the 16-entry / 32 MiB query continuation cache. `CanvasService` reuses `operation()`'s reconciled live-table list and calls `instance.describe({ tableName: first })` after registration instead of repeating full `describe()` scans.

Staging is explicit (`stage:true`), bounded, and capability-scoped. Table-cap and row-cap refusals use `canvas_capacity_exhausted` with `retryable: false`, report live count, cap, and incoming tables/rows, and emit throw-site recovery hints (query staged tables, omit `canvas_id` for a new canvas, narrow selection or lower `stage_max_rows` for row cap, mentioning `sdwis_dataframe_drop` only when `SDWIS_DATAFRAME_DROP_ENABLED=true`; empty fresh canvas row overflow directs callers to narrow selection or lower `stage_max_rows`). Operation-queue (`>= 4`) and framework tenant-cap refusals stay `retryable: true` with explicit recovery hints; non-staging dataframe tools (`sdwis_dataframe_describe`, `sdwis_dataframe_drop`, `sdwis_dataframe_query`) declare `canvas_capacity_exhausted` `when: 'The per-canvas operation queue is full.'`. Query completeness conservatively inherits every live partition. `selection_coverage` separately reports complete source chains and required companions; it never claims SQL lineage. SQL uses framework read-only/file/network/system-catalog gates; do not add a parallel SQL parser. Query continuations read immutable retained results and coverage snapshots.

Describe continuation identity excludes sliding expiry while retaining its original deadline and validating membership, rows, schema and lineage. Forward known typed, caller-correctable SQL diagnostics with path redaction and relevant structured details; unknown database failures, causes and stacks remain internal.

`SDWIS_DATAFRAME_DROP_ENABLED=true` additionally enables table removal. Missing tables and expired canvases return `dropped:false`.

MCPB strips native bindings and explicitly fixes `CANVAS_PROVIDER_TYPE=none`, with no SQL toggle. Keep all six EPA tools usable without native modules; staging fails `canvas_disabled`. npm plugin options must reach the server through Codex `env_vars` or Claude `userConfig` substitutions.

Keep MCPB exclusions root-anchored. `scripts/clean-mcpb.ts` strips dependency agent docs at package roots and preserves runtime modules such as the framework's `dist/ext/skills/`.

Keep package, registry, MCPB, plugin, Docker, and README identities synchronized. The package description is canonical; registry description is a condensed maximum of 100 characters. Exclude `docs/idea.md` from git, npm, Docker, and MCPB.

Root `plugin.json` and `mcp.json` follow Agent Plugins 1.0.0. Root MCP configuration holds only fixed environment values; keep the Codex overlay pointer and its `env_vars` for user configuration. Root `skills/` is an opt-in published skill tree, distinct from the development-only `framework-skills/`; use `framework-skills/add-skill/SKILL.md` only when publishing a skill earns its place.

`createApp({ skills: 'skills' })` serves `skills/epa-drinking-water-guide/SKILL.md` at `skill://epa-drinking-water-guide/SKILL.md`. Keep the tree in npm, Docker, MCPB and plugin delivery; it carries caller workflows, not EPA data resources.

## Commands and verification

| Command | Purpose |
|:---|:---|
| `bun run rebuild` | Clean and compile |
| `bun run devcheck` | Raw lint, formatting, typecheck, security, packaging, and changelog gates |
| `bun run test` | Vitest suite; never substitute bare `bun test` |
| `bun run lint:mcp` | MCP definition checks |
| `bun run lint:packaging` | Cross-surface packaging checks |
| `bun run bundle` | Build, pack, and clean the portable MCPB |
| `bun run tree` | Regenerate `docs/tree.md` |
| `bun run list-skills` | Framework skill registry |
| `bun run start:stdio` / `bun run start:http` | Production transport entry points |
| `bun run changelog:build` / `bun run changelog:check` | Generate or verify the release index |

Run raw devcheck, rebuild, and the full test suite before completion. Use real DuckDB integration tests for SQL/capability behavior and fetch-seam fixtures for EPA contracts. Tests use fake timers, no sleeps or wall-clock assertions. Live verification checks exact source identities and values, continuation boundaries, dual-surface parity, censoring, and limits at maximum and one above in both clamp modes.

Only `.github/workflows/codeql.yml` belongs in GitHub Actions; verification runs locally.

## Changelog

Directory-based source: `changelog/<major.minor>.x/<version>.md`, with concrete version/date and required `summary` frontmatter. `CHANGELOG.md` is generated by `bun run changelog:build`; never edit the index or pristine `changelog/template.md` by hand.

## Publishing

Every release uses `git-wrapup` "Release PR mode", mode `straight-through`, followed by `release-and-publish`. Create the commit stack on `release/<version>`, push it, and open the release PR. Then fast-forward `main` locally with `git merge --ff-only`, tag its tip, push `main` and the tag, delete the release branch, and publish to npm, the MCP Registry, GitHub Releases, and GHCR. Never merge through the GitHub UI or `gh pr merge`; never rewrite pushed commits.
