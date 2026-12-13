# epa-drinking-water-mcp-server - Directory Structure

Generated on: 2026-12-13 17:55:07

```text
epa-drinking-water-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── epa-drinking-water-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── domain/
│   │   ├── inline-limit.ts
│   │   ├── reference.ts
│   │   ├── sdwis-contracts.ts
│   │   ├── sdwis-label-columns.ts
│   │   ├── source-inputs.ts
│   │   ├── source-output.ts
│   │   └── ucmr5-schemas.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── dataframe-describe.tool.ts
│   │           ├── dataframe-drop.tool.ts
│   │           ├── dataframe-query.tool.ts
│   │           ├── get-enforcement-actions.tool.ts
│   │           ├── get-system-profile.tool.ts
│   │           ├── get-violations.tool.ts
│   │           ├── list-reference.tool.ts
│   │           ├── search-contaminants.tool.ts
│   │           └── search-water-systems.tool.ts
│   ├── services/
│   │   ├── dataframe/
│   │   │   └── canvas-service.ts
│   │   ├── sdwis/
│   │   │   ├── drinking-water-service.ts
│   │   │   ├── sdwis-client.ts
│   │   │   └── sdwis-code-labels.ts
│   │   ├── ucmr5/
│   │   │   ├── ucmr5-archive.ts
│   │   │   ├── ucmr5-index.ts
│   │   │   ├── ucmr5-producer.ts
│   │   │   └── ucmr5-service.ts
│   │   └── epa-http-error.ts
│   └── index.ts
├── tests/
│   ├── domain/
│   │   ├── inline-limit.test.ts
│   │   ├── sdwis-contracts.test.ts
│   │   └── source-inputs.test.ts
│   ├── fuzz/
│   ├── integration/
│   │   └── canvas-runtime.test.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── bundle-entries.test.ts
│   ├── services/
│   │   ├── dataframe/
│   │   │   ├── canvas-fixtures.ts
│   │   │   ├── canvas-service.test.ts
│   │   │   └── runtime-fetch.mjs
│   │   ├── sdwis/
│   │   │   ├── sdwis-client.test.ts
│   │   │   └── sdwis-fixtures.ts
│   │   └── ucmr5/
│   │       ├── ucmr5-fixtures.ts
│   │       └── ucmr5-service.test.ts
│   ├── smoke/
│   └── tools/
│       ├── dataframe-tools.test.ts
│       ├── error-contracts.test.ts
│       ├── sdwis-code-selectors.test.ts
│       ├── sdwis-source-dates.test.ts
│       ├── sdwis-source-tools.test.ts
│       ├── source-markdown.test.ts
│       └── ucmr5-producer.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
