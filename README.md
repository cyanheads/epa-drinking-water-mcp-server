<div align="center">
  <h1>@cyanheads/epa-drinking-water-mcp-server</h1>
  <p><b>Search EPA drinking water systems, violations, enforcement actions, and contaminant measurements via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/epa-drinking-water-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.4.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/epa-drinking-water-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/epa-drinking-water-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/epa-drinking-water-mcp-server/releases/latest/download/epa-drinking-water-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22epa-drinking-water-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fepa-drinking-water-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://epa-drinking-water.caseyjhand.com/mcp](https://epa-drinking-water.caseyjhand.com/mcp)

</div>

---

## Overview

EPA drinking-water records from SDWIS DMAP and the UCMR 5 publication. Resolve water systems, inspect historical violations and enforcement, and retrieve Lead and Copper Rule summaries or unregulated-contaminant occurrence measurements. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above, without an API key.

### Tools

| Tool | Description |
|:---|:---|
| `sdwis_list_reference` | Decode identifiers, contaminant namespaces, coverage, standards, and EPA dictionaries |
| `sdwis_search_water_systems` | Find contact-free public water-system inventory |
| `sdwis_get_system_profile` | Retrieve summary, geography, service areas, facilities, or treatment |
| `sdwis_get_violations` | Page reported historical SDWA violations |
| `sdwis_search_contaminants` | Select violations, LCR summaries, or UCMR 5 occurrence |
| `sdwis_get_enforcement_actions` | Retrieve actions or violation associations |
| `sdwis_dataframe_describe` | Inspect tables and provenance inside a supplied canvas |
| `sdwis_dataframe_query` | Run read-only SQL against staged partitions |
| `sdwis_dataframe_drop` | Optionally remove one staged table |

The dataframe tools require npm or Docker with `CANVAS_PROVIDER_TYPE=duckdb`; drop also requires `SDWIS_DATAFRAME_DROP_ENABLED=true`. The Claude Desktop bundle provides the six EPA-reading tools.

The published [caller guide](./skills/epa-drinking-water-guide/SKILL.md) covers evidence chains and staged analysis. Plugin, npm, Docker, and MCPB installs include it; MCP clients can read `skill://epa-drinking-water-guide/SKILL.md` through the Skills extension.

## Capability reference

### `sdwis_list_reference` <sub>tool</sub>

- Required `topic`: `identifiers`, `system_types`, `sources`, `contaminants`, `violation_types`, `enforcement_types`, `treatment`, `service_areas`, `standards`, or `coverage`; optional substring `query`
- Interpretation topics are bundled (`consistency: bundled_reference`, without the SDWIS quarterly caveat); dictionaries are live. SDWIS codes and UCMR analytes remain separate namespaces, with the `PFAS` family selector and labeled lithium entry retained after archive acquisition; standards explain MCL, MCLG, and action levels without classifying historical records as exceedances

---

### `sdwis_search_water_systems` <sub>tool</sub>

- At least one narrowing selector: `pwsid`, `seller_pwsid`, `name_contains`, `state`, `county` (requires state), `population_min` / `population_max`, `source`, `system_type`, `school_or_daycare`, `primacy_agency`, or `pwsid_prefix`; names match literal case-insensitive substrings and counties match normalized names exactly, including punctuation
- `seller_pwsid` finds distinct buyers whose facility records name the seller. Inactive facility connections count. The `activity` filter applies to the buyer system.
- `activity` defaults to `active`; choose `inactive` or `all` explicitly. State means reported legal-entity state; county means county served, and neither establishes complete physical service boundaries
- `school_or_daycare:true` selects reported `Y`, false selects `N`; unknown indicators match neither. Discovery and profile summaries preserve school/daycare and wholesaler source indicators; this is not an inventory of every school receiving public water
- Completed empty selections check supplied `system_type` and `source` values against EPA's live `PWS_TYPE_CODE` and `PRIMARY_SOURCE_CODE` dictionaries (keeping codes open and case-insensitive; `sdwis_list_reference` `topic: "sources"` lists datasets, not `PRIMARY_SOURCE_CODE`)

---

### `sdwis_get_system_profile` <sub>tool</sub>

- Required nine-character alphanumeric `pwsid`; `section` is `summary` (default), `geography`, `service_areas`, `facilities`, or `treatment`, independently paged
- Summary returns `system` with empty `items` and `returned:0`; child sections return `items`. `found` tracks inventory existence: an empty child section can still return `found:true` with an empty-section notice. `found:false` is not a compliance finding; operator contacts and mailing addresses are excluded
- Facilities resolve SDWIS treatment/violation `facility_id` values within the same PWSID; optional exact `facility_id` is valid only for this section. SDWIS and UCMR facility IDs are separate namespaces

---

### `sdwis_get_violations` <sub>tool</sub>

- Require `pwsid` or `state`; optional `county`, `contaminant`, `category`, `health_based`, `compliance_status`, and state-mode system cohort filters (`system_type`, `population_min`, `population_max`, `source`, `school_or_daycare`)
- Violation rows pair compliance status and rule codes with EPA labels (for example, select `R` for Returned to Compliance) and include nullable `primary_source_code` and `pws_type_code` as repeated water-system attributes from EPA DMAP (not properties of the violation; no derived `*_label` columns). A completed empty selection checks supplied open code selectors (`contaminant`, `category`, `compliance_status`, `system_type`, `source`) against EPA's live dictionaries.
- Inclusive `date_from` / `date_to` select compliance-period overlap; a known endpoint can prove overlap despite a missing endpoint. Indeterminate periods are excluded with a count of affected rows examined during the call. Monitoring/reporting violations may lack concentrations
- `contaminant:lead` selects `1030` and Lead and Copper Rule code `5000`, including copper and monitoring records; either exact code selects only itself
- `stage:true` requests a partition; `stage_max_rows` defaults to 5,000 and clamps at 25,000. Supply a held `canvas_id` to add another partition

---

### `sdwis_search_contaminants` <sub>tool</sub>

- Require `dataset` (`violations`, `lcr`, or `ucmr5`) and `pwsid` or `state`; UCMR also accepts `zip` alone without SDWIS membership requests. Additional selectors intersect; county still requires state. `dataset: "violations"` and `dataset: "lcr"` accept state-mode system cohort filters (`system_type`, `population_min`, `population_max`, `source`, `school_or_daycare`, all activities included; disallowed with `pwsid`, missing `state`, or `dataset: "ucmr5"`). Optional contaminant and inclusive dates select compliance periods, LCR sample periods, or UCMR collection dates respectively
- Violation rows include nullable `primary_source_code` and `pws_type_code` as repeated water-system attributes from EPA DMAP (not properties of the violation). Completed empty SDWIS selections check supplied open code selectors (`system_type`, `source`, and violation selectors for `dataset: "violations"`) against EPA's live dictionaries. LCR lead/copper select PB90/CU90 summaries, not household samples. UCMR `PFAS` covers 29 analytes; lithium is separate. `zip` and `detected_only` are UCMR-only; service ZIP is not sample location, and censored values remain unknown below reporting limits
- Supports `stage`, `canvas_id`, and `stage_max_rows` (5,000 default, 25,000 maximum). Cold UCMR calls may need a 180-second client timeout; broad `state`/`county` scopes resolve reported-state membership through resumable pages before returning occurrence rows

---

### `sdwis_get_enforcement_actions` <sub>tool</sub>

- Actions require `pwsid` or reported legal-entity `state`, with optional state-qualified `county` and state-mode system cohort filters (`system_type`, `population_min`, `population_max`, `source`, `school_or_daycare`; `section: "actions"` without `violation_id` only, all activities included); geographic membership resolves before action retrieval. `section: "associations"` and any `violation_id` filter require `pwsid`; supplied geography still intersects that system
- `action_type`, `originator`, and inclusive enforcement-date filters apply only to actions. Associations page separately; cold EPA association reads can exceed the 45-second budget (`upstream_timeout`) — retry later, or read `section: "actions"` without `violation_id` and match `latest_enforcement_id` / `rtc_enforcement_id` from `sdwis_get_violations`. Source action text does not imply a federal order or monetary penalty
- Action types match the complete published code exactly and case-insensitively, including punctuation; missing dictionary labels remain null. Completed empty selections check supplied `action_type`, `originator`, `system_type`, and `source` values against EPA's live dictionaries.
- `originator_label` gives EPA’s description of the action’s `originator_code`.
- Supports `stage`, `canvas_id`, and `stage_max_rows` (5,000 default, 25,000 maximum)

---

### `sdwis_dataframe_describe` <sub>tool</sub>

- Required caller-held `canvas_id`; optional exact `table_name`; `limit` defaults to 10 with a cap of 500 and `cursor` pagination
- One whole table per item includes its `columns` array, row count, expiry, filters, provenance, completeness, and continuation. Each column includes the normalized `type` and DuckDB's exact `engineType` when reported
- Describe continuations retain their original deadline (at most 15 minutes or table expiry when issued) and reject changed membership, rows, schema, or lineage. Query-driven TTL extensions preserve cursor identity; responses report current authoritative expiry
- `selection_coverage` reports which source partitions and required companion relations remain staged, separately from SQL results

---

### `sdwis_dataframe_query` <sub>tool</sub>

- Required `canvas_id` and one read-only SELECT, WITH, or FROM statement in `sql` (at most 20,000 characters); describe the canvas first
- Retains at most `CANVAS_DEFAULT_ROW_LIMIT` (framework default 10,000), bounded by 25,000. `row_count`, `truncated`, and `has_more` distinguish retained rows from omitted rows; continuations read an immutable result for up to 15 minutes
- File, network, write, and system-catalog access are refused. `source_complete` conservatively includes every live source partition, including tables the SQL does not reference
- Choose column aliases and CTE names distinct from DuckDB metadata view names
- Known caller-correctable SQL errors preserve path-redacted diagnostics and structured details; unknown engine/database failures remain generic
- `selection_coverage.chain_complete` confirms the canvas holds a complete source retrieval chain; it does not establish which tables the SQL uses or override `truncated`. Query continuations retain the original coverage snapshot

---

### `sdwis_dataframe_drop` <sub>tool</sub>

- Required `canvas_id` and exact `table_name`; requires `CANVAS_PROVIDER_TYPE=duckdb` and `SDWIS_DATAFRAME_DROP_ENABLED=true`
- Idempotent: missing tables or expired canvases return `dropped:false`; other staged partitions remain available

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

EPA-specific:

- Keyless SDWIS reads over EPA DMAP, paced at one request per second with priority-aware admission (optional quarter and empty-selector diagnostic probes yield to required reads), and every returned row rechecked against the requested predicates
- Contact-free inventory and service membership; source codes kept alongside EPA dictionary labels, which stay null when EPA has none
- Geographic analyses can reuse completed reported-state or state-and-county membership (including state-mode cohort filters) for one hour across violations, enforcement actions, and LCR. A notice dates the reused membership. Each selection retrieves its own fact rows.
- Quarterly SDWIS records, LCR summaries, and limited-participation UCMR 5 monitoring kept distinct; empty results establish neither current compliance, tap-water safety, nor contaminant absence
- UCMR 5 archive downloaded and indexed once per published revision on first use; censored results keep a null value with the reporting limit

Agent-friendly output:

- Provenance — `effective_filters`, source URL, `retrieved_at`, publication/HTTP validators when available, optional `violation_enf_assoc_quarter` (e.g., `"2026Q3"`) on live SDWIS DMAP outputs and staged lineage reflecting only `sdwis.violation_enf_assoc`'s `submissionyearquarter` (not dating other SDWIS DMAP tables; reused from association reads or probed hourly, omitted with a notice if unavailable, and omitted on bundled reference topics and UCMR 5), and interpretation caveats; source dates keep their calendar day, with non-midnight timestamps in a `_raw` field
- Completeness — `source_complete:false` can stay false with `has_more:false` once earlier rows went to other pages or partitions; aggregation does not restore it
- Source coverage — `selection_partition` identifies a retrieval and its delivered partition; canvas `selection_coverage` distinguishes a fully staged chain from missing, dropped, or expired partitions and companions
- Whole-record paging — every `limit` defaults to 10 with a cap of 500. Ready pages return the requested number of available whole rows; bounded source work can checkpoint earlier. Follow `next_cursor` with unchanged selectors, including empty `phase:membership` pages; finished selections release their live slots immediately, and continuable source cursors expire after 15 idle minutes
- Lossless output — `content[]` and `structuredContent` carry the same values, including large rows. Byte size does not shorten pages. `SDWIS_CLAMP_LIMITS=true` clamps over-cap requests with a notice, log entry and counter increment; false advertises and enforces a strict maximum of 500

## Getting started

No EPA account or API key is required. Connect to the hosted instance, no install:

```sh
claude mcp add --transport http epa-drinking-water-mcp-server https://epa-drinking-water.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add epa-drinking-water-mcp-server -- npx -y @cyanheads/epa-drinking-water-mcp-server
```

For other MCP clients, add this stdio configuration:

```json
{
  "mcpServers": {
    "epa-drinking-water-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/epa-drinking-water-mcp-server"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio"
      }
    }
  }
}
```

For SQL staging, add `"CANVAS_PROVIDER_TYPE": "duckdb"` to `env` (Docker: `-e CANVAS_PROVIDER_TYPE=duckdb`), call a source tool with `stage:true`, and pass the returned `dataset.canvas_id` to `sdwis_dataframe_describe` and `sdwis_dataframe_query`. Each canvas holds up to 250 staged tables and 250,000 staged rows; table-cap and row-cap refusals return non-retryable `canvas_capacity_exhausted` with recovery guidance (query staged tables, omit `canvas_id` for a new canvas, narrow the selection or lower `stage_max_rows`, or drop a table when `SDWIS_DATAFRAME_DROP_ENABLED=true`). The Claude Desktop bundle fixes `CANVAS_PROVIDER_TYPE=none`; staging there returns `canvas_disabled`.

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).
- Network access to `data.epa.gov` and `www.epa.gov`; allow a 180-second client timeout for the first UCMR call, which downloads and indexes the archive.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/epa-drinking-water-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd epa-drinking-water-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment (optional):**

```sh
cp .env.example .env
# set CANVAS_PROVIDER_TYPE=duckdb to enable SQL staging
```

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `SDWIS_CLAMP_LIMITS` | Clamp `limit` above 500 with a notice; false advertises and enforces a strict maximum | `true` |
| `SDWIS_DATAFRAME_DROP_ENABLED` | Enable early removal of staged tables when canvas is enabled | `false` |
| `CANVAS_PROVIDER_TYPE` | `none` or `duckdb`; npm/Docker supports DuckDB, MCPB fixes `none` | `none` |
| `CANVAS_DEFAULT_ROW_LIMIT` | SQL row ceiling, bounded by server maximum 25,000 | `10000` |
| `CANVAS_DEFAULT_MEMORY_LIMIT_MB` | Per-engine budget, at most 512 MiB | `512` |
| `MCP_TRANSPORT_TYPE` | `stdio` or `http` | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address; Docker binds `0.0.0.0` | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP port | `3010` |
| `MCP_AUTH_MODE` | `none`, `jwt`, or `oauth` | `none` |
| `MCP_LOG_LEVEL` | Minimum log level | `info` |
| `OTEL_ENABLED` | Enable OpenTelemetry | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

```sh
bun run rebuild
bun run start:stdio
# or bun run start:http
bun run devcheck
bun run test
```

### Docker

```sh
docker build -t epa-drinking-water-mcp-server .
docker run --rm -p 3010:3010 epa-drinking-water-mcp-server
```

The image defaults to Streamable HTTP on port 3010 with stateless sessions. Add `-e CANVAS_PROVIDER_TYPE=duckdb` for SQL staging.

## Project structure

| Path | Purpose |
|:---|:---|
| `src/index.ts` | Registration, source initialization, and optional canvas |
| `src/config` | Paging clamp and dataframe-drop configuration |
| `src/domain` | Selectors, reference data, schemas, and dual-surface formatting |
| `src/mcp-server/tools/definitions` | Six EPA tools and three optional dataframe tools |
| `src/services/sdwis` | Validated DMAP reads, membership, paging, and joins |
| `src/services/ucmr5` | Archive acquisition, parsing, indexing, and occurrence |
| `src/services/dataframe` | Capability-scoped staging, SQL, expiry, and removal |
| `tests` | Domain, service, tool, and integration tests |
| `scripts` | Build, checks, packaging, and release tooling |
| `skills/epa-drinking-water-guide` | Published caller workflow guide, also served over MCP |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging; source results never go to `ctx.state` or user storage
- Register new tools in the `createApp()` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields, and never infer compliance, household exposure, or exceedances

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
