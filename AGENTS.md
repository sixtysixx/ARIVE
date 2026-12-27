# Repository Guidelines

## Project Overview

ARIVE is an MCP gateway that routes AI-client tool calls through semantic LSP, RAG, memory, and shell tooling instead of raw grep/Bash. It exposes gateway tools (`arive_capabilities`, `arive_status`, `arive_guard`, `arive_reasoned_debug`), local tool factories for each downstream namespace, a suggestion index that drives routing, a unified hook engine across twenty-one native client adapters, and slash commands with native command-file plus MCP-prompt surfaces.

## Architecture & Data Flow

1. **Gateway** (`src/index.ts`): creates the `ToolRegistry`, builds the MCP `Server`, registers local tools and downstream namespaces, and serves `prompts/list`/`prompts/get`.
2. **Tool dispatch**: `arive_capabilities` → `index.forJob(job, runtime)`; every local tool attaches suggestions via `withSuggestions(result, suggestions)` writing `_meta.arive.suggest`.
3. **Suggest index** (`src/core/suggest.ts` + `src/core/suggestions.ts`): local specs keyed by tool name plus `DOWNSTREAM_SUGGESTIONS` (think.step, dap._, mem.remember, lh._). `resolveRole(role)` replaces old `deps.find` candidate arrays.
4. **Hook pipeline** (`src/core/client-policy.ts`, `src/core/hook-host.ts`, `src/cli/install.ts`): `evaluatePreToolUseHook` normalizes `{host, tool, args}`, runs `checkClientPolicy`, then `HookEngine.checkCall`. Twenty-one native hook adapters; all others are fallback.
5. **Slash commands** (`src/cli/commands.ts`): `renderCommandFile` generates Markdown/TOML command files for Claude Code, Codex, Gemini CLI, and OpenCode from the same `PROMPTS` definitions served over MCP.

## Key Directories

| Directory        | Purpose                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `src/core/`      | Registry, catalog, results, suggest index, suggestions, client policy, hook host, hook engine    |
| `src/local/`     | Per-namespace tool factories (lsp, rag, web, sh, memory, context, prompts, skills, capabilities) |
| `src/cli/`       | Install/uninstall, hook evaluation, command rendering                                            |
| `src/pipelines/` | `arive_reasoned_debug` pipeline using `resolve(role)`                                            |
| `tests/`         | Unit, integration, e2e, coverage-gate tests                                                      |
| `lean/`          | Lean repository checks (`RepoChecks.lean`, Lake project)                                         |

## Development Commands

| Command                              | Purpose                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `bun run start`                      | Start the ARIVE MCP gateway                                               |
| `bun run tsc`                        | TypeScript typecheck                                                      |
| `bun test`                           | Run the full test suite                                                   |
| `bun run test:coverage`              | Run tests with coverage + coverage gate                                   |
| `bun run verify`                     | `tsc` + `bun test` + `test:coverage`                                      |
| `bun run check:lean`                 | Optional Lean repo checks + `bun run verify` (requires Lean/Lake on PATH) |
| `bun run arive install --with-rules` | Install ARIVE into detected AI clients                                    |
| `bun run arive uninstall`            | Remove ARIVE-managed files                                                |

## Code Conventions & Common Patterns

- **Strict TypeScript**: no `any`; use `unknown`, generics, or schema validation at trust boundaries.
- **No ad-hoc routing tables**: routing flows through `SuggestionIndex` / `forJob` / `resolveRole`. Never add a second routing table.
- **Tool results**: use `textResult` / `errorResult` from `src/core/results.ts`; attach suggestions only via `withSuggestions(result, suggestions)` writing `_meta.arive.suggest`.
- **Suggest pattern**: every local tool declares `suggest.useWhen`; local role equals `tool.name`; dynamic downstream roles use `namespace.role`; pipelines call `resolveRole`; `arive_capabilities` is generated from the index, never hard-coded.
- **Hooks**: client hooks normalize to `{host, tool, args}`, run `checkClientPolicy`, then `HookEngine.checkCall`. Docs are server-side only (`HookEngine.annotate`).
- **Slash commands**: generated from `PROMPTS` in `src/local/prompts.ts`; managed files carry `<!-- arive:managed -->` / `# arive:managed` markers; uninstall removes only marked files.

## Testing & QA

- Framework: Bun test (`bun test`).
- Coverage: `bun run test:coverage` runs `scripts/check-coverage.ts` which requires 100% lines/functions/branches on every retained `src/**/*.ts` file (excluding `src/**/*.test.ts`).
- `bun run verify` runs `tsc`, `bun test`, and `test:coverage` together.
- `bun run check:lean` runs the Lean repository checker (`lean/RepoChecks.lean`) when Lean and Lake are on `PATH`; it validates repository invariants and then invokes `bun run verify`. It is optional and not part of `bun run verify`.

## Tool Routing Rules

Prefer ARIVE semantic tools over raw grep/shell:

- Symbols: `get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `get_diagnostics`, `rename_symbol`, `replace_symbol_body`
- Concepts: `rag_index`, `rag_query`
- Memory: `mem_recall`, `mem_remember`
- Shell/web: `sh_run`, `sh_run_batch`, `sh_session`, `read_url`, `web_search`
- Verification: `verify_status` → `verify_init` → `verify_statement` → `verify_lean`

## Important Files

| File                        | Purpose                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `src/index.ts`              | MCP server entry, registry construction, tool dispatch                                    |
| `src/core/registry.ts`      | `ToolRegistry`, `SuggestionIndex`, `SuggestionRuntime`, `registerLocal`                   |
| `src/core/suggest.ts`       | `SuggestionSpec`, `Suggestion`, `SuggestionIndex`, `localSpecs`                           |
| `src/core/suggestions.ts`   | `DOWNSTREAM_SUGGESTIONS` (12 downstream roles)                                            |
| `src/core/results.ts`       | `textResult`, `errorResult`, `withSuggestions`, `LocalTool`                               |
| `src/core/client-policy.ts` | `checkClientPolicy`, `ARIVE_DISABLE_HOOK` escape hatch                                    |
| `src/core/hook-host.ts`     | `HookHost` union (21 hosts), `CLIENT_HOOK_SUPPORT`, `resolveHookHost`                      |
| `src/core/hooks.ts`         | `HookEngine` (guard checks, doc annotation)                                               |
| `src/local/prompts.ts`      | `PROMPTS` (6 prompt definitions)                                                          |
| `src/cli/commands.ts`       | `renderCommandFile`, `commandPath`, native command clients                                |
| `src/cli/install.ts`        | `runInstall`, `runUninstall`, `evaluatePreToolUseHook`, `detectHookTargets`               |
| `src/local/capabilities.ts` | `createCapabilityTool`, `AGENTS_MD_BOOTSTRAP`, `resolveAgentsMdStatus`                    |
| `src/pipelines/index.ts`    | `arive_reasoned_debug`, `resolve(role)`                                                   |
| `src/local/verify/tools.ts` | `verify_status`, `verify_init`, `verify_statement`, `verify_lean`                         |
| `lean/RepoChecks.lean`      | Lean repo checks (files, version consistency, skill frontmatter, provenance, full verify) |

## Runtime/Tooling Preferences

- Runtime: Bun (bun run, bun test)
- Package manager: Bun (no npm/pnpm/yarn/npx/pip)
- TypeScript: strict, no `any`

## Suggest Pattern

Every local tool declares a `suggest` object with `useWhen` (and optional `next`, `onError`, `args`). The local role is exactly `tool.name` — no separate role field. Dynamic downstream roles use `namespace.role` (e.g. `dap.breakpoint` → `dap:*`). Pipelines call `resolveRole(role)` instead of `deps.find`. Suggestions are attached only through `withSuggestions` in `_meta.arive.suggest`; text content is never changed. `arive_capabilities` is generated from `SuggestionIndex.forJob`; never add a second routing table.

## Hooks and Slash Commands

**Twenty-one native hook adapters**: antigravity, claude-code, zcode, gemini-cli, hermes, pi, omp, omo, opencode, kilo-code, dsh, freebuff, cursor, windsurf, cline, roo-code, github-copilot-cli, amp, kiro-cli, muse, zed. Every other client is `fallback`: it receives the installed rule file (where one exists) plus MCP prompts, while server-side `HookEngine` still enforces guards on every ARIVE tool call.

**`arive_guard`**: keeps its existing `abort`/`reminder` contract. If `abort` is true, discard tool output and re-issue with the reminder text.

**Six slash commands**: `arive-orient`, `arive-debug`, `arive-search`, `arive-suggest-pattern`, `arive-guard`, `arive-status`. Native command files are generated for Claude Code, Codex, Gemini CLI, and OpenCode; all other clients use MCP prompts.

## Namespaces

`think_*`, `lsp_*`, `dap_*`, `search_*`, `web_search`, `read_url`, `sh_*`, `mem_*`, `context_*`, `rag_*`, `lh_*`, `verify_*`.

**Gateway tools**: `arive_reasoned_debug`, `arive_status`, `arive_guard`, `arive_capabilities`.

**Prompt-library tools** (separate from gateway): `list_patterns`, `render_pattern`, `list_strategies`, `apply_strategy`, `suggest_pattern`.

The retired ruleset is absent — no retired namespace, no retired-ruleset tools.
