# Changelog

## 3.6.1 - 2026-12-31

### Added

- **`split-task` skill.** Added the vendored `split-task` skill for breaking broad tasks into ordered waves of parallel work with a `.arive/plans/<slug>/` plan and to-do ledger.
- **LSP server discovery and fallbacks.** Added `commandExists` and `resolveServerSpec` in `src/local/lsp/manager.ts` with `uvx`/`bunx` fallbacks for Python, TypeScript, C/C++, and PHP, marking unavailable servers as `disabled` so `LspManager` fails fast with an actionable install/override message.
- **Update availability check.** Added `isNewerVersion` (`src/core/version.ts`) and `resolveRemoteVersion` (`src/cli/update.ts`). `arive update` skips reinstalling when already up to date, returning `"No update available, maybe switch branches?"` on `master`/`main` (or default) and `"No update is available."` on other branches such as `beta`.

### Changed

- **Expanded `arive doctor`.** `runDoctor` now accepts injectable `cwd`, `homes`, and `lspDeps`, and reports `arive.config.json` status, `arive lsp doctor` output, client target counts, and hook target counts.
- **Startup banner.** MCP startup prints `arive <version>` and checks whether a newer version is available from the stored update version or changelog before suggesting `arive update`.
- **Faster CI and test coverage.** Enabled `bun test --parallel` in `test:coverage` (cutting local runtime from ~56s to ~26s) and added `--ignore-scripts` to `bun install --frozen-lockfile` in `.github/workflows/ci.yml`.
- **Dependencies.** Updated transitive packages within lockfile ranges (`ajv`, `eventsource-parser`, `fast-deep-equal`, `get-intrinsic`, `iconv-lite`, `json-schema-traverse`).

### Tests

- Added coverage for `runUpdate` up-to-date branch messages and `resolveRemoteVersion` error paths, expanded `runDoctor` assertions, the `stored === VERSION` startup changelog check, and disabled LSP server startup rejection.

## 3.6.0 - 2026-12-27

### Added

- **21 native hook adapters and Freebuff support.** Added the `freebuff` install target (`~/.freebuff/mcp.json`, `~/.freebuff/hooks.json`, `FREEBUFF_HOME` override) plus ten native hook providers — `cursor`, `windsurf`, `cline`, `roo-code`, `github-copilot-cli`, `amp`, `kiro-cli`, `muse`, `zed`, and `freebuff` — with one shared alias table (`resolveHookHost`) in `src/core/hook-host.ts` and generic JSON hook upserts/removals for every non-ZCode host.
- **Skill library additions.** Vendored `brainstorming`, `executing-plans`, `find-skills`, and `mcp-builder` (with upstream reference guides, evaluation scripts, and Apache-2.0 license), and merged Anthropic's `skill-creator` evaluation/description-optimization workflow into ARIVE's interview-first `skill-creator`. Emoji markers were replaced with plain ASCII labels; new skills use `bunx` and ARIVE branch, workspace, and ledger conventions where upstream referenced missing helper skills or scripts.

### Changed

- **Type and code hygiene.** Replaced `bun-types` with `@types/bun`, removed `as any` from gateway code and tests, narrowed `PromptDef.render` roles and `NativeCommandClient` types, hoisted regexes in the tool registry, replaced repeated `anchors()` scans with match indices in the web scrapers, and simplified `findPackageRoot` and `compareChangelog` in `src/cli/changelog.ts`.
- **Documentation.** README now uses Mermaid charts for the architecture, namespace routing, context compression, guard-hook pipeline order, and client hook evaluation, with compact tables, a fixed `sh_*` note, and Web search moved before License. AGENTS.md adds a Skills section and cleaner tables; CREDITS.md paragraphs are unwrapped.
- **Toolchain and CI.** TypeScript updated to 7.1.2, Bun requirement raised to 1.5+, and mcp-builder requirements now cap `mcp` below 2.x so the vendored v1 `streamablehttp_client` import keeps working. CI now pins Bun 1.5.0, caches the Bun install cache, uses frozen-lockfile installs, runs with read-only permissions, job timeouts, concurrency cancellation, current action majors, and installs ripgrep only when missing.

### Fixed

- **Hook output and update changelog.** Interactive `arive hook` output now handles `hookSpecificOutput.permissionDecision === "deny"` and prints the reason; `arive update` changelog now reports the stored `fromVersion` when it differs from the installed version; help output lists `arive hook <host>` and every supported host.
- **Kilo Code Review findings.** `runExternalProcess` now catches a throwing `onTimeout` watcher, falls back to killing the child, and settles with exit code 124 instead of leaving the promise unsettled. `detectProjectLanguages` no longer casts an unchecked `languageForPath` result, and the Pi guard placeholder now names Pi instead of DSH.
- **Interactive hook output parsing.** `arive hook <host>` parses TTY-mode hook output through `parseHookOutput`, so a non-JSON or non-object result no longer throws and falls back to the allowed message.

### Tests

- Expanded hook-host, CLI install, and index coverage tests for the new hosts, Freebuff home resolution, host aliases, deny output, and changelog `fromVersion`.
- Updated tests for the `@types/bun` switch, `PromptDef.render` role narrowing, and the web scraper `anchors()` match index.
- Added a runner test for an `onTimeout` callback that throws; kept the `testlang` LSP fallback test with a comment explaining the dynamic `ARIVE_LSP_OVERRIDE_<LANG>` lookup.

## 3.5.3 - 2026-12-25 - woah christmas update!!

### Added

- Removed slash-command generation from install/uninstall; MCP prompts remain available.
- `arive hook <host>` now prints a readable success/deny message when run interactively (JSON preserved when piped).
- `arive-guard.ts` extension placeholder now exports a valid no-op factory, eliminating the "does not export a valid factory function" warning.
- `arive update` changelog now resolves when invoked outside the package root (installed binary location fallback).

### Fixed

- Stored update version persists under the resolved package root instead of being dropped when cwd is not a package root.

## 3.5.2 - 2026-12-24

### Added

- `performance-alternatives` skill: evidence-backed research workflow for finding faster libraries, algorithms, and coding methods with mandatory security, visual fidelity, and functionality non-regression gates.
- `arive update` should now show changelog between past and updated version(s)

### Tests

- Added an explicit escaping match to `tests/sh-shell-posix.test.ts` so the `expandGlob` root filter's catch path runs on every platform, fixing the Linux coverage gate.

## 3.5.1 - 2026-12-21

### Fixed

- **Client hook stdin stall.** `arive hook <host>` no longer waits forever when the client keeps stdin open. `readStdinText` now has a 2 second timeout for hook calls (`src/index.ts`): it stops reading, closes the stream, and returns the data read so far. The Hermes hook wrapper (`src/cli/upserts.ts`) has the same 2 second timeout.

### Tests

- Added open-stdin timeout tests to `tests/index-coverage.test.ts`.

## 3.5.0 — 2026-12-20

### Added

- **`verify_*` namespace (in-process).** Added `verify_status`, `verify_init`, `verify_statement`, and `verify_lean` (`src/local/verify/tools.ts`) for Lean/Lake toolchain discovery, minimal project scaffolding, statement elaboration with a temporary `sorry`, and Lean file/project checks with `sorry` detection. Binaries resolve from `ARIVE_LEAN_BIN` / `ARIVE_LAKE_BIN` with `lean` / `lake` fallbacks; ARIVE never installs toolchains. Registered in the namespace catalog, tool annotations, config validation, and suggestion routing.
- **Repository Lean checks.** Added the `lean/` Lake project and `bun run check:lean`. `lean/RepoChecks.lean` validates required files, package version consistency across `package.json` / `src/core/version.ts` / `arive.config.example.json` / `CHANGELOG.md`, skill frontmatter across `.agents/skills`, `grill-me` provenance and rejected-skill absence, then runs `bun run verify` (typecheck + tests + coverage gate). Requires Lean and Lake on `PATH`; separate from `bun run verify`.
- **`grill-me` skill.** Vendored the self-contained `grilling` interview protocol from `mattpocock/skills` (MIT) as `.agents/skills/grill-me/SKILL.md` with `LICENSE` and `CREDITS.md` provenance. The upstream delegator and sibling skills are not vendored.

### Changed

- **Documentation.** README gains the `verify_*` namespace row, Formal verification section, `check:lean` command, and Lean layout entry; `AGENTS.md` documents the namespace, verification tool chain, `check:lean`, and `lean/` project. `.gitignore` ignores `.agents/` and Lean build outputs.
- **Version 3.5.0.** Bumped `package.json`, `src/core/version.ts`, `arive.config.example.json`, and `package-lock.json`.

### Tests

- Added `tests/verify-coverage.test.ts` (100% coverage of the verify tools), plus `tests/catalog.test.ts`, `tests/config.test.ts`, `tests/config-coverage.test.ts`, and `tests/gateway.e2e.test.ts` coverage for the `verify_*` namespace and missing-binary paths.

## 3.4.0 — 2026-12-13

### Added

- **`web_search` / `read_url` (in-process).** Keyless multi-provider web search with sequential fallback (Keenable, DuckDuckGo, Startpage, Mojeek, Ecosia, Hacker News, Parallel) plus credentialed Exa, Firecrawl, and Perplexity providers and a gated Google browser provider (`src/local/web/*`). `read_url` returns clean Markdown via Jina Reader with a local HTML fallback and SSRF guard. Configured by the new `web` config section (`keyless`, `chain`, `timeoutMs`, `googleBrowser`) and env vars `WEB_KEYLESS`, `WEB_SEARCH_CHAIN`, `WEB_SEARCH_TIMEOUT_MS`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `FIRECRAWL_BASE_URL`, `PERPLEXITY_API_KEY`, `PARALLEL_API_KEY`, `JINA_API_KEY`, `WEB_GOOGLE_BROWSER_PATH`. No new dependencies.
- **Prompts library.** Vendored prompt patterns and strategies served by token-capped `list_patterns` / `render_pattern` / `list_strategies` / `apply_strategy` / `suggest_pattern` tools.

### Changed

- **Structured tool routing.** Every local tool declares a `useWhen` suggestion; `arive_capabilities` and gateway instructions are generated from `SuggestionIndex` (including downstream role resolution), and suggestions are attached only in `_meta.arive.suggest`.
- **Unified client hooks and slash commands.** Ten native hook adapters share one policy engine with server-side guard enforcement; six MCP prompts (`arive-orient`, `arive-debug`, `arive-search`, `arive-suggest-pattern`, `arive-guard`, `arive-status`) are also rendered as native command files for Claude Code, Codex, Gemini CLI, and OpenCode.
- **Removed the retired ruleset namespace and its tools.**
- **Tool descriptions under 80 characters.** Exposed descriptions are clipped to keep tool listings compact; the canonical single-line description is preserved in `_meta.arive.description` when abbreviated.
- **Parallel free web-search endpoint.** The `parallel` web provider now calls Parallel's keyless MCP endpoint `https://mcp.parallel.ai/mcp` (`web_search`) instead of the legacy `search.parallel.ai/mcp` endpoint, parses MCP SSE/JSON responses, and omits the unsupported `max_results` argument. Anonymous use is rate-limited but never billed; `PARALLEL_API_KEY` remains optional for higher limits.

### Fixed

- **`arive update`.** Resolves the remote commit SHA to bypass the pinned global lockfile, handles `--help` in subcommands, and bypasses the Bun cache.

### Tests

- Added `tests/web-search.test.ts`, `tests/web-read.test.ts`, and web config cases in `tests/config.test.ts` (mocked fetch, no network).

## 3.3.0 — 2026-12-08

### Added

- **`sh_*` namespace (in-process).** Added `sh_run`, `sh_run_batch`, and `sh_session` for fast POSIX shell execution, DAG batching, persistent sessions, and SSRF-guarded cached web digest (`src/local/sh/*`).
- **Multi-agent CLI installer and hooks.** Added `arive install`, `arive uninstall`, `arive hook`, and `arive doctor` in `src/cli/install.ts`, supporting Claude, Codex, Antigravity, Gemini CLI, Hermes, OMP, OMO, OpenCode, Kilo Code, Copilot CLI, VS Code, Cline, Roo Code, Factory Droid, Amp, Kiro, Goose, Zed, Grok, Muse, Junie, Kimi Code, Mastra Code, Pi, ZCode, and DSH.
- **`arive update`.** Added `arive update [--master | --beta | --branch <name>] [--dry-run]` to update the global install via `bun add -g github:sixtysixx/ARIVE` (defaulting to the latest branch, with `master` or `beta` channel selection).
- **Tests.** Added `tests/sh-and-install.test.ts`.

### Changed

- **LSP diagnostics & capability steering.** Improved directory diagnostics handling in `src/local/lsp/tools.ts`, updated server-side capability steering in `src/local/capabilities.ts` and `src/index.ts`, and updated the `AGENTS.md` bootstrap template.

## 3.2.0 — 2026-12-04

### Added

- `skills` namespace: `skills_list`, `skills_read`, `skills_search`, `skills_fetch` for discovering and installing agent skills from disk/GitHub.
- `AGENTS.md` with ARIVE-first and online-research directives.
- `CREDITS.md` consolidating project credits and inspiration.
- `agents-md-creator` and `implicit-state-machine-finder` skills.

## 3.1.0 — 2026-11-27

Two new namespaces, an active-use router, and one-shot doc hooks. `NAMESPACES` grows to eight (`lh`), the gateway gains one tool (`arive_capabilities`), and every client now receives an awareness snippet after its first successful call. Minor, not major: every change adds to the 3.0.0 surface — no existing tool, response field, or config key changed meaning. The one difference a client can observe in ordinary use is the default doc snippet described under Changed, and `"docs": []` restores the undecorated result.

### Added

- **`lh_*` namespace.** The five-tool LongHorizon-Harness MCP server (`lh_start_run`, `lh_run_status`, `lh_stop_run`, `lh_resume_run`, `lh_inject_feedback`) is spawned over stdio, enabled by default, and never compressed — a run status is the answer. The pin is commit `634030370a9d41ac1c1c6ea7c07bc96ca1d24462` rather than the 0.1.8 release, because `lh-harness` 0.1.8 on PyPI predates `lh-harness mcp-server`; `uvx` builds it on first use. Upstream is POSIX-only, so a native Windows host gets upstream's own control-bus error from `lh_start_run` instead of a started run, and the namespace stays visible in `arive_status`.
- **`arive_capabilities`.** A job-to-tool map with each entry's use-when trigger, live namespace availability, and the same routing text advertised in `instructions`; `job` filters it by substring.
- **`hooks.docs[].once`.** A doc can be injected at most once per gateway process, which is what makes a default awareness snippet affordable. The one shot is spent when the block is appended, so a call that does not match costs nothing.
- **Two default docs.** `arive-awareness` (every tool, once) routes a new session to search, retrieval, memory, and long-horizon runs; `lh-driver` (each `lh_start_run`) explains polling, steering, and stopping a run.

### Changed

- **`mergeConfig` rejects a downstream for an in-process namespace** instead of silently ignoring it.
- **`arive_capabilities` consumes `usable`** from `arive_status` to avoid advertising a dead end: a namespace whose discovery failed is listed but not offered.
- **Downstreams get `PATHEXT` on Windows.** The SDK's curated default environment omits it, so launchers that resolve a console tool by name — `uv`, and the `git` it runs for a git-pinned package — reported the tool as missing. The standard list is passed when the gateway's own environment lacks it.

### Tests

- New `tests/capabilities.test.ts` (availability, filter, instruction echo), and `tests/fixtures/fake_lh.ts` (the five upstream tools).
- `tests/gateway.e2e.test.ts` now boots with `lh` pointed at that fixture and asserts `lh_start_run` is not double-prefixed and `arive_capabilities` routes. `tests/hooks.test.ts` covers the one-shot doc, and `tests/catalog.test.ts` covers the two new compression policies.

## 3.0.0 — 2026-11-22

Thirteen implicit state machines gained one explicit vocabulary each: impossible combinations are now unrepresentable or rejected with an error that names the field and the fix, and every reported state matches what the next call will do.

The major bump covers one breaking wire change: `arive_status.namespaces.<ns>.enabled` was replaced by `configured` plus `usable`. Every other response change is additive.

### Added

- `arive_status.namespaces.<ns>` now reports `configured` (enabled in config or backed by routes) and `usable` (a tool can be called right now). A hard spawn failure is `{tools: 0, configured: true, usable: false, error}`; a disabled namespace is `configured: false`.
- `arive_status.downstreams.*` gained `closed`. A closed client is terminal: `close()` then `listTools()` rejects instead of respawning the child.
- Guard blocks carry `kind: "violation" | "unevaluated"`. An unevaluable rule blocks with `retry: false` and increments `hooks.unevaluated` instead of counting as an enforced policy.
- `rag_query.vectorSearch` gained `skipped`, `ranked`, and `rankingTruncated`, and the response gained `candidateLimit: 2000`. `rag_stats.embeddings.staleVectors` counts vectors whose width does not match the indexed dimensions.
- The debug composite records `dap_terminate` (and fails the run when the session leaks).

### Changed

- **`runCommand` reports one `outcome`** (`exited`/`timeout`/`stopped`/`capExceeded`/`spawnError`) instead of `timedOut`/`stopped` booleans that could both be true.
- **Guard AST rules scan nested arguments.** Every string leaf of the call arguments is parsed (bounded to 8 levels and 50 values); deeper or extra values are reported in `degraded`, never skipped silently.
- **`ctx:` durability follows the write.** A failed disk spill reports `durable: false` with the failure, and reusing a ref whose file was pruned rewrites it before returning.
- **`rag_index` rejects `force:true, embed:false`** when a provider is configured: the reset would discard every vector and the run could not replace them.
- **`rag_forget` refuses to run during `rag_index`**, because the in-flight run would write the forgotten file back.
- **Debug breakpoints are set before launch**, with exactly one post-launch retry for adapters that reject pre-launch configuration.
- **Memory drawer identity includes `hall`**, so rewriting the same content into a different hall creates a second drawer instead of moving the first.
- **Config paths anchor to the config file.** Relative `memory.dbPath`, `rag.dbPath`, and `compression.storeDir` resolve against the config file's directory; `ARIVE_*` env values stay cwd-relative.
- **`ARIVE_ENABLE` and `ARIVE_DISABLE` naming the same namespace is an error** instead of a silent disable.

### Fixed

- `search_query` no longer reports truncation when the result count is exactly `maxResults`; ripgrep's trailing `end` event is not a dropped match.

## 2.3.0 — 2026-11-18

Guard hooks at the tool boundary, one catalogue for namespace knowledge, and four hot-path fixes. No wire-protocol change: the gateway gains one tool (`arive_guard`), one config block (`hooks`), and `arive_status.hooks`.

The minor bump covers the new tool and the new config surface. The refactor and the performance work are behaviour-preserving, with one exception worth knowing: the compression exemptions now follow the namespace catalogue instead of a hardcoded name list, so `context_compress` and `context_stats` join `context_retrieve` and `rag_*` in never being replaced by a `ctx:` envelope.

### Added

- **Guard hooks.** `hooks.guards` declares rules with an `id`, a `scope` (`args`/`text`/`both`), optional `tool` and `condition` regular expressions, an `action` (`block`/`warn`), and the `guidance` a caller must follow instead. The gateway never sees the model's token stream, so enforcement happens at the boundary it owns: a `tools/call` whose arguments match a blocking rule returns `isError` with `executed: false`, the rule, its guidance, and a `<system-reminder>` block, and the tool never runs. Pipeline order is fixed — guard, dispatch, compress, annotate — so a `ctx:` envelope can never swallow the guidance. Rules are compiled once at startup and a malformed rule fails startup rather than failing open at call time; arrays replace defaults instead of merging item by item.
- **`arive_guard`.** Evaluates the same compiled rules against generated text and returns `blocked`/`abort` with a `reminder`, so a client can validate output before committing it; `includeRules: true` returns the rule set. The configured rules are also rendered into the server `instructions`, so no client carries its own copy.
- **Doc hooks.** `hooks.docs` appends `<arive-doc>` snippets to the results of tools selected by a `tool` pattern, which puts project conventions where the call happens.
- **`astCondition`.** `{ pattern, lang, selector?, strictness? }` matches structure with ast-grep instead of bytes, against each string argument or the supplied text. A missing `sg`, an unusable pattern, or a run past `astTimeoutMs` is reported in `degraded` and counted as no match — never as a silent pass; `hooks.onAstError: "block"` turns an unevaluable rule into a blocked call. Identical patterns run `sg` once per check.

### Changed

- **One namespace catalogue.** `NAMESPACE_INFO` now owns each prefix's summary and compression policy; the server `instructions`, the compression decisions (`ToolRegistry.isCompressible`), and the README table all derive from it instead of from four hand-kept copies. `tests/catalog.test.ts` compares the README table against `NAMESPACES`, so the duplication cannot return unnoticed.
- **Compression exemptions are declared per tool.** `arive_status` and `arive_guard` carry `compressible: false`, and `context_*`/`rag_*` are exempt by namespace policy rather than by a name list in the entry point.
- **`arive_status` reports `hooks`** counters: guards, docs, checks, blocked, warned, astChecks, astErrors.

### Performance

- **`search_query` and `search_files` stream ripgrep.** `runCommand` gained a line callback that kills the child when the caller has enough, so a capped query no longer buffers or parses the whole repository. A stopped child is not mistaken for an unrunnable binary.
- **Compression spills leave the request path.** Disk writes are queued in submission order and pruned after the write; `flush()` runs during shutdown so a ref handed to a client survives the restart it implies. The startup and periodic prunes share one selection rule.
- **`rag_query` decodes vectors zero-copy** when the blob is 4-byte aligned and rejects dimension mismatches before touching their bytes; `rag_index` yields to the event loop every 25 files, so other in-flight requests run during a large index.

### Tests

- New `tests/catalog.test.ts` (catalogue/README drift, compression policy), `tests/exec.test.ts` (line callback, early kill, byte cap), `tests/rag-vectors.test.ts` (aligned and offset round trips, no aliasing), `tests/hooks.test.ts` (scope separation, tool filter, warn annotation, doc injection, rule validation, blocked envelope), and `tests/hooks.ast.test.ts` (real `sg` when spawnable, skipped otherwise; degrade behaviour with injected runners).
- `tests/gateway.e2e.test.ts` boots the real server and asserts a blocked `search_query`, `arive_guard`'s abort payload, and `arive_guard` in the tool list; `tests/search.test.ts` and `tests/compressor.test.ts` gained cap and spill-flush coverage.

## 2.2.0 — 2026-11-18

Adds a seventh namespace. `rag_*` is a local hybrid-retrieval adapter — incremental line-ranged indexing over a file tree, BM25 ranking in SQLite FTS5, and optional vector fusion — so the gateway can answer "where is this implemented?" without a network round trip or an API key.

### Added

- **`rag_*` namespace (in-process).** `rag_index` walks a tree with ripgrep and stores line-ranged chunks in SQLite FTS5. Indexing is incremental by mtime+size and then SHA-256, skips binaries, oversized files, and files with a single line over 4000 characters, prunes files that disappeared under the indexed root, and refuses to prune when the enumeration was capped (`truncated`), because a truncated list looks like a directory full of deletions.
- **`rag_query` fuses lexical and vector rank.** BM25 is weighted 4× toward a code-aware identifier column (`compressPayload` indexes as `compresspayload`, `compress`, `payload`), so identifiers match without camelCase guessing. With `rag.embeddings.provider` set to `ollama` or `openai`, chunk embeddings are stored alongside the chunks and fused with reciprocal rank; results carry `path:line-line` citations, a per-file cap, and a character budget.
- **Degradation instead of failure.** An unreachable provider, a missing API key, or a model switch without `force: true` leaves lexical results intact and reports `degraded.reason`. Missing vectors are backfilled by the next `rag_index`. The default provider is `none`, so no network call happens unless configured.
- **Config surface.** `rag.{dbPath,chunkChars,chunkOverlapChars,maxFileBytes,maxFiles,defaultTopK,maxTopK,maxPerFile,maxVectorScan}` and `rag.embeddings.{provider,model,baseUrl,apiKeyEnv,batchSize,timeoutMs}` merge over defaults and are validated; `$ARIVE_RAG_DB` overrides the index path. A disabled `rag` downstream slot is reserved for the official Qdrant server (`uvx mcp-server-qdrant`) and loses name collisions to the local adapter.

### Changed

- **`arive_status` reports `local.ragDb`**, and its note lists the `rag` adapter.
- **Retrieval results are never compressed.** The `context_*` exemption now covers `rag_*` too: an envelope would hide the citations and chunk text the caller asked for. `rag_index` and `rag_stats` summaries stay readable for the same reason.

## 2.1.0 — 2026-11-12

Reliability and correctness pass over the gateway. The local tool surface, downstream failure costs, memory/compression/search semantics, and configuration validation changed; the wire protocol only gained one advertised capability.

The minor bump reflects three observable behavior changes rather than new tools: `mem_remember` unions tags on re-write instead of replacing them, gateway-level `arive_*` results are now subject to the compression threshold, and a `close()` that races a startup handshake reports `Namespace "…" was closed during startup` instead of silently connecting. Everything else is a fix.

### Changed

- **Discovery is background work.** `ToolRegistry` installs local adapters synchronously, waits at most one second on the first `tools/list`, and then serves the route table without touching any downstream. The gateway advertises `tools.listChanged` and emits `notifications/tools/list_changed` when the aggregated list actually changes. A downstream call still waits for discovery before routing, and a namespace that failed discovery is retried once when a tool in it is called explicitly.
- **Downstream listing no longer re-spawns.** Tools reported during discovery are cached on the route, so `tools/list` costs no downstream request. The old `namespaceFromError` string matching is gone; failed results are attributed by array index.
- **Reconnect cooldown.** A failed spawn or a closed transport parks the downstream for 30 seconds (`RETRY_COOLDOWN_MS`), exposed as `status().retryInMs` and shown by `arive_status`. Explicit tool calls bypass the cooldown.
- **Timeouts are enforced by the MCP request layer.** `connectTimeoutMs` and `callTimeoutMs` are passed as `RequestOptions.timeout` instead of racing an abandoned promise, so a hanging request is cancelled. Timeout errors read `<namespace> tools/list timed out after …` and `<namespace>/<tool> timed out after …`. The hand-rolled `withTimeout` helper is deleted.
- **`context_compress` lost its `contentType` argument.** It was a namespace hint that let a caller misfile a payload; the tool now always stores under `context`.
- **`arive_status` reports `discovery` state** (`discovered`, `discovering`) alongside namespace counts.
- **Search results report truncation honestly.** Hitting `maxResults` is detected before dropping a match, and both adapters return `truncated`. A timeout is reported as a timeout instead of a failed spawn.

### Fixed

- **`close()` is authoritative.** `DownstreamClient.close()` bumps a generation counter, and a handshake that completes afterwards closes its own client instead of installing it, so a shutdown can no longer be overtaken by an in-flight `connect()`. It also clears `lastError`/`retryAt`, so a deliberate close reports `connected: false` with no phantom failure or cooldown.
- **A dead downstream no longer keeps stale routes.** A closed transport now notifies `ToolRegistry`, which marks discovery stale and re-lists: the cooldown makes the dead namespace fail fast, its routes are dropped, `discoveryErrors` gains the message, and `tools/list_changed` fires. `namespaceSummary()` gained an `enabled` flag so a disabled namespace stops looking like a healthy empty one.
- **`ctx:` refs are validated.** `ContextCompressor.retrieve` accepts only `ctx:` plus 32 hex characters, so a ref such as `ctx:../../secret` can no longer steer the disk read. The unread `namespace` field on a compression entry is gone; refs are now an id, not a path fragment.
- **The debug pipeline's ledger is honest.** When the launch fails or no DAP tool exists, `dap_breakpoints`/`dap_continue`/`dap_stack`/`dap_variables` are recorded as `skipped` instead of vanishing, a missing capability is recorded as `skipped` rather than omitted, and `ok` is no longer `true` for a run in which nothing succeeded.
- **Capability lookup follows the caller's preference order.** `ToolRegistry.findTool` iterates candidates before routes, so `["launch", "attach"]` resolves to `launch` even when the downstream lists `attach` first. The old unordered `includes` also matched by iteration order.
- **A memory drawer keeps its tags.** `mem_remember` merged nothing, so re-writing a drawer replaced its tags. It now unions them with the stored set, and its description says so.
- **A lowered `memory.maxItems` takes effect at open.** The store prunes in its constructor instead of waiting for the next write.
- **Recall returns what it wrote.** `mem_recall` used to patch `access_count`/`last_accessed` onto a pre-update snapshot; it now uses `UPDATE … RETURNING *` and reorders the rows to the original ranking.
- **Compression is a threshold, not a name check.** Gateway-level tools (`arive_reasoned_debug`) were exempt from compression because their prefix is not a namespace; they now follow the global threshold, and `arive_status` is exempt explicitly instead. Compression marks results with `structuredContentOmitted: true` when it drops structured content, and `context_compress` reports disabled compression as an error instead of blaming the payload size.
- **Search separates "killed" from "missing".** `ExecResult` carries `signal`; a ripgrep killed by a signal reports `ripgrep was killed by <signal>` instead of "install ripgrep", and a byte-capped run now contributes to `truncated`.
- **Shutdown drains in-flight calls.** The gateway refuses new calls once shutdown starts, waits up to five seconds for running ones, and only then closes downstreams and the memory database.
- **A bare `--config` is fatal.** `--config`/`-c` with no following path exits 1 with `--config requires a path` instead of ignoring the flag and starting on defaults.
- **Error results are no longer compressed.** An `isError` result used to be replaced by a `ctx:` envelope, hiding the failure text behind a reference. `ContextCompressor.apply` returns error results verbatim.
- **The disk compression store is bounded.** Files older than 7 days are pruned, then the oldest entries above 256 MiB, at startup and at most hourly. Each prune is best-effort and logs instead of throwing.
- **Recall updates access metadata.** `mem_recall` bumped nothing, so `ORDER BY last_accessed` was effectively `ORDER BY created_at`. Recalled drawers now get a new `last_accessed` and an incremented `access_count`, and the returned rows show the incremented values.
- **`mem_recall` normalizes filters like `mem_remember`.** Remembering with `wing: "My Wing"` and recalling with the same string previously matched nothing, because only writes were slugged.
- **LIKE wildcards in a query are literal.** `mem_recall({ query: "100%" })` matched every drawer; `%` and `_` are now escaped.
- **A missing explicit config file is an error.** `--config <path>` and `$ARIVE_CONFIG` pointing at a nonexistent file now fail with `Config file not found: …` instead of silently running on defaults. `./arive.config.json` stays optional.
- **Numeric settings are validated.** `compression.maxEntries`, `compression.previewChars`, `memory.maxItems`, and `search.maxResults` reject values that cannot work (`0`, negatives, non-integers) instead of degrading at runtime.
- **A child that dies mid-`rg` no longer risks an unhandled stdin error.** `runCommand` attaches a no-op stdin error listener.

### Tests

- New `tests/timeout.test.ts` (slow fixture, cooldown), `tests/search.test.ts` (truncation), `tests/context.test.ts` (envelope namespace, no `contentType`). `tests/registry.test.ts` covers a hung downstream, change notifications, namespace-less local tools, and callee-triggered rediscovery. `tests/gateway.e2e.test.ts` asserts late discovery and the `tools/list_changed` counter. `tests/memory.test.ts` covers access counts, wing normalization, and wildcard escaping. `tests/compressor.test.ts` covers error passthrough and disk pruning. `tests/config.test.ts` covers required paths and numeric validation.
- New coverage for the state-machine fixes: `tests/downstream.test.ts` closes a client mid-handshake and asserts it stays closed without a phantom error; `tests/registry.test.ts` covers close-triggered route invalidation, the `enabled` flag, and capability preference order; `tests/compressor.test.ts` rejects unissued refs; `tests/pipelines.test.ts` covers a failed launch and a run with no successes; `tests/memory.test.ts` covers tag merging and startup pruning; `tests/search.test.ts` separates a killed child from a missing binary; `tests/gateway.e2e.test.ts` compresses composite output while leaving `arive_status` readable.

## 2.0.0 — 2026-10-26

Version bump only; behavior is unchanged apart from one reporting fix. The tool surface made incompatible by `5575c50` is now reflected in the number clients see.

### Changed

- `version` raised from `1.0.0` to `2.0.0`. Seven `arive_*` tools (`arive_compress`, `arive_decompress`, `arive_explain`, `arive_memory_bank`, `arive_think`, `arive_verify`, `arive_workspace`) were removed in `5575c50` with no major bump, so a cached `1.0.0` and a current build answered `tools/list` differently under the same version.
- The reported version now has one source, `src/core/version.ts`. Previously `src/index.ts` hard-coded `1.0.0` while `src/core/config.ts` defaulted separately, so the two could drift. `tests/version.test.ts` asserts that `VERSION`, `package.json`, the default config, and `arive.config.example.json` all agree.

### Fixed

- `server.version` from a config file or `ARIVE_CONFIG` was parsed and validated but never used: the MCP `initialize` handshake and the startup log both read the hard-coded constant. Both now read `config.server.version`, so a configured version is actually reported. Default output is unchanged: `arive 2.0.0 ready`.

## 1.0.0 — 2026-10-24

Retroactive record for commit `5575c50`, which landed on `master` with an empty body. Everything below is reconstructed from that diff; it adds no behavior. It shipped as `1.0.0`, and the published tool surface changed incompatibly under that number.

### Changed

- The server is now a **namespaced MCP gateway**: one stdio process that spawns `think` (`@modelcontextprotocol/server-sequential-thinking`), `lsp` (`agent-lsp`), and `dap` (`dap-mcp`), serves `search`, `mem`, and `context` from in-process adapters, and exposes everything as `<namespace>_<tool>` with local adapters winning name collisions.
- `src/index.ts` reduced from 822 to 146 changed lines: namespaced routing, compression middleware, and `arive_status`.
- Configuration moved into `src/core/config.ts`: defaults, deep merge by namespace, `ARIVE_*` env overrides, and validation. `arive.config.example.json` mirrors the defaults.
- Reversible compression is now `context_compress` / `context_retrieve` / `context_stats` with `ctx:` refs, replacing the `ccr:` registry and its hash verification path.
- `@modelcontextprotocol/sdk` raised to `^1.32.2`; `typescript` moved from dependencies to devDependencies; `promptfoo` and `bun-types` versions bumped.
- `tsc` script changed from `tsc` to `tsc --noEmit`.

### Removed — in-house ARIVE five-phase engine

The Phase A/R/I/V/E implementations were deleted and are not stubs or placeholders:

| Removed                                                                                   | Was                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/analyze/{content_router,smart_crusher,ast_compressor,cache_aligner,ccr_registry}.ts` | Content classification, JSON crushing, AST trimming, cache alignment, `ccr:` store                                           |
| `src/reason/{sequential_engine,memory_bank}.ts`                                           | Graph-based backtracking reasoning, hash-chained memory bank                                                                 |
| `src/integrate/{workspace,hook_manager}.ts`                                               | `.arive-tasks/` worktrees, `pre-*`/`post-*` hooks                                                                            |
| `src/verify/{tdd_runner,validator}.ts`                                                    | TDD loop with failure backpropagation                                                                                        |
| `src/explain/fade_formatter.ts`                                                           | `lite`/`full`/`ultra` telegraphic text formatter                                                                             |
| `src/mcp/{compact.ts,tools/*}`                                                            | `arive_compress`, `arive_decompress`, `arive_explain`, `arive_memory_bank`, `arive_think`, `arive_verify`, `arive_workspace` |
| `src/lifecycle.ts`                                                                        | Server lifecycle wiring for the above                                                                                        |

README states the exclusion explicitly: worktree automation, the persistent REPL kernel, and the Ponytail ruleset namespace are intentionally not part of this build. `arive_status` and `arive_reasoned_debug` are the only remaining `arive_*` tools.

### Removed — repository tooling

- **Benchmarks**: `BENCHMARKS.md`, `promptfooconfig.yaml`, `scripts/prepare_prompt.ts`, `scripts/benchmark_arive_toolset.ts`, `scripts/benchmark_arive_prompts_multi.ts`, `scripts/mock_provider.js`, and the `benchmark*` scripts. The old README carried a with/without results table (including an "infinite improvement" row) that no longer has a harness behind it; the table went with the harness.
- **Rule generation**: `scripts/sync_rules.ts`, `rules/fade.md`, `.fallowrc.json`, the `rules:sync` / `rules:check` scripts, and the CI `Rule Sync` job.
- **Per-editor mirrors**: `.agents/rules/`, `.antigravity/`, `.claudecode/`, `.clinerules`, `.cline/`, `.cursor/`, `.kilocode*`, `.kiro/`, `.omp/`, `.openclaw/` (including the skill mirrors), `.opencode/`, `.roo/`, `.windsurf/`, `skills/`, `mcp_config.json`, `opencode.json`, `opencode.mjs`, `plugin.json`. `.agents/mcp.json` and the renamed `claude_desktop_config.json` remain as client examples.
- **Hooks**: `.arive/hooks/{pre,post}-{reason,verify}.ts`. `.arive/` is now ignored wholesale as gateway runtime state.

### Added

- `src/core/{compressor,config,exec,log,mcp-client,registry,results}.ts` — compression middleware, config, ripgrep spawn wrapper, stderr logging, lazy downstream client with timeouts and reconnect, route table, result helpers.
- `src/local/{context,memory,search,index}.ts` — in-process context store, SQLite spatial memory, ripgrep search.
- `src/pipelines/index.ts` — `arive_reasoned_debug`, which reports per-step `ok` / `skipped` / `failed` instead of fabricating missing capabilities.
- Test suites: `compressor`, `config`, `downstream`, `memory`, `pipelines`, `registry`, and a stdio `gateway.e2e` (37 tests over 7 files, including `tests/fixtures/fake_downstream.ts`). The suites deleted alongside their modules were `workspace_flow`, `memory_bank`, `index`, `ccr_registry`, `analyze_pipeline`, `hook_manager`, `sequential_engine`, `sequential_engine_sqlite`, `integrate`, `compact`, `verify`, `fade_formatter`.
- CI installs `ripgrep` before running the suite, because the `search` adapter shells out to it.

### Verification

At `5575c50`: `bun run tsc` clean, `bun test` 37 pass / 0 fail, `bun run src/index.ts` starts and reports `{"downstreams":["think","lsp","dap"],"compression":"2000 tokens"}`.
