# ARIVE

**A**ggregate · **R**etrieve · **I**ndex · **V**ectorize · **E**nvelope

- **Aggregate** — namespaced tool aggregation across downstream MCP servers (`ToolRegistry`)
- **Retrieve** — `rag_query`, `search_query`, `mem_recall`, `context_retrieve`
- **Index** — `rag_index` (line-ranged chunk store), memory drawers
- **Vectorize** — optional Ollama/OpenAI embeddings, cosine fusion with BM25
- **Envelope** — oversized output replaced by a `ctx:` ref that recovers losslessly

```mermaid
flowchart LR
    client["MCP client"] -->|stdio| router

    subgraph gateway["ARIVE gateway"]
        direction LR
        router["namespaced router"] --> compress["compression middleware"] --> result["result"]
    end

    router --> spawned
    router --> local
    router --> pipeline

    subgraph spawned["Spawned MCP servers"]
        think["think"]
        lsp["lsp"]
        dap["dap"]
        lh["lh"]
    end

    subgraph local["In-process adapters"]
        search["search"]
        mem["mem"]
        context["context"]
        rag["rag"]
    end

    subgraph pipeline["Composite pipeline"]
        debug["arive_reasoned_debug"]
    end
```

Downstream MCP servers can optionally override the in-process `mem`, `search`, and `rag` adapters when enabled in config.

## Namespaces

Every exposed tool carries a strict prefix, so a server can never collide with another namespace.

| Prefix                                                                          | Backing implementation                                                    | Tools                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `think_*`                                                                       | `@modelcontextprotocol/server-sequential-thinking`, spawned               | dynamic (reasoning steps, backtracking)                                                                                                                                                                                                                                                  |
| `lsp_*`                                                                         | `agent-lsp`, spawned                                                      | dynamic (language-server diagnostics and speculation)                                                                                                                                                                                                                                    |
| `dap_*`                                                                         | `dap-mcp`, spawned                                                        | dynamic (debugger operations)                                                                                                                                                                                                                                                            |
| `search_*`                                                                      | **in-process** ripgrep adapter                                            | `search_query`, `search_files`                                                                                                                                                                                                                                                           |
| `web_search`, `read_url`                                                        | **in-process** keyless web search + URL reader                            | `web_search`, `read_url`                                                                                                                                                                                                                                                                 |
| `sh_*`                                                                          | **in-process** fast POSIX shell, DAG batch & web fetch                    | `sh_run`, `sh_run_batch`, `sh_session`                                                                                                                                                                                                                                                   |
| `mem_*`                                                                         | **in-process** SQLite spatial memory                                      | `mem_remember`, `mem_recall`, `mem_forget`, `mem_stats`                                                                                                                                                                                                                                  |
| `context_*`                                                                     | **in-process** reversible compressor                                      | `context_compress`, `context_retrieve`, `context_stats`                                                                                                                                                                                                                                  |
| `rag_*`                                                                         | **in-process** SQLite FTS5 retrieval, optional embeddings                 | `rag_index`, `rag_query`, `rag_stats`, `rag_forget`                                                                                                                                                                                                                                      |
| `lh_*`                                                                          | **LongHorizon-Harness** MCP server, built by `uvx` from the pinned commit | `lh_start_run`, `lh_run_status`, `lh_stop_run`, `lh_resume_run`, `lh_inject_feedback`                                                                                                                                                                                                    |
| `verify_*`                                                                      | **in-process** Lean verification adapters                                 | `verify_status`, `verify_init`, `verify_statement`, `verify_lean`                                                                                                                                                                                                                        |
| The `sh_*` tools parse a single POSIX shell language on every platform: `&&`, ` |                                                                           | `, pipelines, redirects, and quoting are handled in-process, and commands without a built-in equivalent run as external executables without a shell wrapper. On Windows hosts write sh/bash syntax — PowerShell, cmd.exe batch syntax, and other host-shell dialects are not understood. |

Several upstream projects in this lineage are libraries or rulesets rather than installable MCP servers. Spawning a command that does not exist would be worse than useless, so those capabilities are implemented locally with the same semantics (reversible compression, ripgrep search, spatial memory, hybrid retrieval). The four real MCP packages are spawned over stdio and their full tool surface is aggregated.

Local adapters win name collisions. Everything else from a downstream server is exposed as `<namespace>_<sanitized tool name>`, with routing back to the original tool name preserved.

The `lh` server is the one downstream pinned to a git commit rather than a release: `lh-harness` 0.1.8 on PyPI predates `lh-harness mcp-server`, so `uvx` builds commit `6340303` on first use. Runs are POSIX-only upstream (macOS, Linux, WSL); on a native Windows host `lh_start_run` returns upstream's own error instead of starting, and the namespace stays visible in `arive_status`.

## Gateway tools

| Tool                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `arive_reasoned_debug` | Runs sequential-thinking steps, sets breakpoints before launching a DAP session, inspects stack and variables, terminates the session, and stores findings in memory.                                                                                                                                                                                                                                                                                                    |
| `arive_status`         | Reports namespace tool counts, whether each namespace is `configured` (enabled in config or backed by routes) and `usable` (a tool can be called now), downstream connection state and reconnect cooldown, discovery state, memory and retrieval paths, compression store usage, and hook counters. A transport that dies invalidates its routes immediately, so a dead namespace reports `tools: 0`, `usable: false`, and the failure rather than its last known count. |
| `arive_guard`          | Evaluates the configured guard rules against generated text and returns `abort: true` with the matching rule's guidance. Pass `includeRules: true` to receive the rule set.                                                                                                                                                                                                                                                                                              |
| `arive_capabilities`   | Returns the job-to-tool map, each tool's use-when trigger, live namespace availability, and the same routing text the gateway advertises in `instructions`.                                                                                                                                                                                                                                                                                                              |

The composite returns a `steps` array with `ok`, `skipped`, or `failed` per step. A missing capability is reported as `skipped` with a reason — it is never silently fabricated. Breakpoints are set before launch, because adapters that configure on launch never bind a breakpoint set afterwards; if the pre-launch call fails, one retry follows a successful launch. When the session does not launch, `dap_continue`, `dap_stack`, and `dap_variables` are recorded as `skipped` rather than omitted. A launched session is always terminated: `dap_terminate` is recorded in a `finally` block, and a failed terminate fails the run, so a leaked debugger cannot look like a clean result.

`mem_remember` is idempotent per (wing, room, hall, content): re-writing the same drawer merges its tags and updates importance. Rewriting the same content into a different hall creates a second drawer instead of moving the first, so a `hall` filter can always find it. A lowered `memory.maxItems` is enforced when the store opens, not at the next write.

`rag_index` walks a file tree with ripgrep, splits each file into line-ranged chunks, and stores them in SQLite FTS5 (BM25 weighted 4× toward a code-aware identifier column, so `compressPayload` also matches `compress` and `payload`). Indexing is incremental: equal mtime+size is skipped without reading, and an identical SHA-256 only refreshes the timestamp. Binaries, files over `rag.maxFileBytes`, and files with a single line over 4000 characters are skipped; files that disappeared under the indexed root are pruned. Vectors are optional — with `rag.embeddings.provider` set to `ollama` or `openai`, chunk embeddings are added and `rag_query` fuses BM25 with cosine similarity by reciprocal rank; failure of the provider degrades to lexical results and reports `degraded.reason` instead of failing the query, and missing vectors are backfilled by the next `rag_index`. `rag_query` returns `path:line-line` citations and never compresses them. `force: true` with `embed: false` is rejected when an embedding provider is configured, because the forced reset would discard every vector and the run could not replace them. `rag_forget` refuses to run while `rag_index` is in flight, because the run would write the forgotten file back. Ranking is bounded at `candidateLimit` (2000); the response reports `vectorSearch.ranked`, `vectorSearch.rankingTruncated`, and `vectorSearch.skipped` for wrong-width vectors, and `rag_stats.embeddings.staleVectors` counts stored vectors whose width does not match the indexed dimensions.

Downstream discovery runs in the background: the first `tools/list` answers with local adapters after at most one second of waiting, and the gateway emits `notifications/tools/list_changed` when spawned servers finish reporting. A call to a downstream tool waits for discovery before routing, so a client that ignores the notification still works.

> Worktree-based automation, the persistent REPL kernel, and the Ponytail ruleset namespace are intentionally not part of this build.

## Skills

ARIVE ships its vendored Agent Skills in `.agents/skills/` (validated by `lean/RepoChecks.lean`), discovers them from there, `~/.config/omp/skills`, and `ARIVE_SKILLS_PATHS`, and exposes them through `skills_list`, `skills_read`, `skills_search`, and `skills_fetch`. Each skill is a `SKILL.md` with single-line frontmatter; several bundle `references/`, `scripts/`, or `assets/` that load only when needed.

| Skill                    | What it does                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents-md-creator`      | Creates or updates an AGENTS.md (or CLAUDE.md, .cursorrules, copilot-instructions) with ARIVE-first guidance.                                       |
| `antislop-code`          | Comment hygiene: removes generic AI-slop comments, keeps valuable ones, leaves code untouched.                                                       |
| `brainstorming`          | Turns an idea into an agreed design before building: asks what the user wants and why, lays out approaches, writes a design doc for approval.        |
| `codebase-overview`      | Whole-repo audit of performance, dependency freshness, library alternatives, and CodeRabbit-style findings (report only).                             |
| `commit-reviewer`        | CodeRabbit-style review of commits or ranges with severity-ranked findings and concrete fixes.                                                       |
| `executing-plans`        | Executes an implementation plan inline, task by task, with a progress ledger, TDD, and one final whole-branch review.                                 |
| `find-skills`            | Discovers and installs skills from the open skills ecosystem via `bunx skills`, with install-count, source, and security checks.                      |
| `grill-me`               | Relentless frontier-round interview that sharpens a plan or design before building.                                                                  |
| `implicit-state-machine-finder` | Finds implicit state machines (flags, nullable fields, status strings) and ranks the risky combinations.                                      |
| `install-anti-slop`      | Installs, updates, or migrates the vendored anti-slop Oxlint plugin rules.                                                                           |
| `mcp-builder`            | Builds high-quality MCP servers in TypeScript (SDK v2/v1) or Python (FastMCP), with reference guides, evaluation harness, and scripts.                |
| `performance-alternatives` | Evidence-backed research for faster libraries, methods, and algorithms with non-regression gates.                                                 |
| `skill-creator`          | Creates or revises skills through a frontier interview, drafts them, runs evals against baselines, and optimizes descriptions for triggering.         |

## Reversible context compression

All tool results except `context_retrieve`, `arive_status`, and the `rag_*` family are inspected. When a text block exceeds `thresholdTokens` (approximate: 4 chars per token, default 2000), it is replaced by an envelope:

```json
{
  "_arive_compressed": true,
  "ref": "ctx:4f1c…",
  "originalChars": 48210,
  "preview": "…",
  "hint": "Call context_retrieve with {\"ref\":\"ctx:4f1c…\"} to recover it."
}
```

The original is retained losslessly in an LRU (default 500 entries) and optionally spilled to disk so refs survive restarts. Non-text blocks (images, audio, resources) are never touched. Set `compression.storeDir` to enable persistence; the disk cache is pruned at startup and hourly, dropping files older than 7 days and then the oldest entries above 256 MiB. The envelope's `durable` flag reflects the write that actually happened: a failed spill reports `durable: false` with the failure in `hint`, and reusing a ref whose file was pruned rewrites it before returning. Error results (`isError`) are never compressed, so a failure message always reaches the client verbatim.

Gateway-level tools (`arive_reasoned_debug`) follow the same global threshold. The exemptions are declared per tool instead of by name here: `arive_status` (health stays readable), `arive_guard` (the abort decision is the answer), and the `context_*` and `rag_*` families (compression must never hide the payload or the retrieval answer being asked for) carry `compressible: false` on the tool, and a namespace configured with `compress: false` inherits the exemption for its own tools. When compression replaces `structuredContent`, the result carries `structuredContentOmitted: true`, which distinguishes "the gateway dropped it" from "the server never sent any".

`context_compress` refuses with an error when compression is disabled by configuration (`compression.enabled=false`, `ARIVE_COMPRESS=0`); pass `force: true` to store the payload anyway.

## Guard hooks

Rules live in `arive.config.json` under `hooks` and are compiled once at startup, so a malformed rule fails startup instead of failing open at call time. When the key is present the whole block replaces the defaults, and `guards`/`docs` are ordered lists: arrays replace, they never merge item by item.

```json
{
  "hooks": {
    "enabled": true,
    "maxScanChars": 20000,
    "astTimeoutMs": 3000,
    "onAstError": "skip",
    "guards": [
      {
        "id": "no-credential-scan",
        "description": "No literal credential search",
        "scope": "both",
        "tool": "^search_",
        "condition": "AKIA[0-9A-Z]{16}",
        "action": "block",
        "guidance": "Never scan for literal credentials; reference secrets by name."
      }
    ],
    "docs": [
      {
        "id": "ts-strict",
        "tool": "^lsp_",
        "title": "Strict TypeScript",
        "text": "The project builds with strict: true."
      }
    ]
  }
}
```

| Field                   | Meaning                                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guards[].scope`        | `args` (default) checks a call's arguments, `text` checks text passed to `arive_guard`, `both` does either.                                         |
| `guards[].tool`         | Regular expression tested against the tool name; absent means every tool.                                                                           |
| `guards[].condition`    | Regular expression tested against `JSON.stringify(arguments)` or the supplied text, truncated to `maxScanChars`.                                    |
| `guards[].astCondition` | `{ pattern, lang, selector?, strictness? }`, evaluated by `ast-grep`: a structural match on each string leaf of the arguments or the supplied text. |
| `guards[].action`       | `block` (default) returns guidance instead of running the tool; `warn` appends guidance to the result.                                              |
| `guards[].guidance`     | What the caller must do instead. This is the text a blocked call returns.                                                                           |
| `docs[].tool`           | Regular expression selecting the tools whose results receive this snippet.                                                                          |
| `docs[].once`           | Inject this snippet at most once per gateway process.                                                                                               |

`condition` and `astCondition` are independent: a rule can carry either or both, and either one matching satisfies it.

Two docs ship by default: `arive-awareness` (every tool, once per process, naming the capability router) and `lh-driver` (each `lh_start_run`, describing how to poll, steer, and stop a run). A client that parses a single JSON block should set `"docs": []` to restore the undecorated result.

`astCondition` matches structure instead of bytes, so `{ "pattern": "require($M)", "lang": "ts" }` blocks CommonJS requires whatever the quoting or spacing. Every string leaf of the arguments is parsed, not just top-level values, so `{ payload: { code: "…" } }` and `{ files: ["…"] }` are covered; the walk is bounded to 8 levels and 50 values, and anything beyond that is reported in `degraded` rather than skipped silently. An argument longer than `maxScanChars` is likewise skipped with a `degraded` note. `ast-grep` is optional: a missing `sg`, a pattern it cannot apply, or a run past `astTimeoutMs` is reported in `degraded` and counted as no match — never as a silent pass. Set `onAstError` to `block` to make an unevaluable rule block the call instead. Identical patterns run `sg` once per check.

The pipeline order is fixed: **guard check → dispatch → compression → append reminders and docs**. A blocking rule returns `isError: true` with `executed: false`, the matched rule, its guidance, and a `<system-reminder>` block; the tool never runs, so a blocked call costs nothing. The payload's `kind` distinguishes a rule that matched (`violation`, `retry: true`) from one that could not be evaluated (`unevaluated`, `retry: false`); the latter also increments `hooks.unevaluated`, so "policy enforced" and "policy unavailable" are separate counters. Guidance is appended after compression, so a `ctx:` envelope can never swallow the reason.

Client contract: call `arive_guard` with generated text before committing it. When the response has `abort: true`, discard the output and re-issue the turn with the returned `reminder`. The same rules are described in the server `instructions`, so a client does not carry its own copy.

`arive hook <host>` reads the hook input from stdin with a 2 second timeout. If the client keeps stdin open, the hook stops reading, closes the stream, and answers with its default response instead of stalling. The Hermes hook wrapper uses the same timeout. Supported hosts are antigravity, claude-code, zcode, gemini-cli, hermes, pi, omp, omo, opencode, kilo-code, dsh, freebuff, cursor, windsurf, cline, roo-code, github-copilot-cli, amp, kiro-cli, muse, and zed, plus common aliases (for example `agy`, `claude`, `copilot`, `kiro`, `roo`). Hook hosts use one shared JSON layout (`hooks` entries with the host's matcher), and `arive install --with-rules` writes the hook file for each detected client.

## Run

From a local checkout:

```bash
bun install
bun run start                 # or: bun run src/index.ts
bun run start -- --config ./arive.config.json --verbose
```

Directly from GitHub, with no clone (default branch):

```bash
bun add -g github:sixtysixx/ARIVE
```

Beta branch:

```bash
bun add -g github:sixtysixx/ARIVE#beta
```

Bun downloads the repository into its package cache and runs the `arive` bin, installing production dependencies on first launch. `-g` installs it globally (`~/.bun/install/global`) instead of into the current project's `package.json`; without it the package is a per-project dependency. The command reads `arive.config.json` and writes state relative to the **current working directory**, so each project keeps its own configuration and memory.

Requirements: Bun ≥ 1.1 and ripgrep (`rg`) on `PATH`. Optional Lean/Lake binaries enable the `verify_*` tools. `git` is only needed if a downstream server is installed from a GitHub URL.

> The GitHub link serves the repository's default branch. Changes in your working tree become available through it only after they are committed and pushed.

## Configuration

Configuration is optional. Defaults live in `src/core/config.ts`: four spawned servers (`think`, `lsp`, `dap`, `lh`) enabled, four local adapters active (`search`, `mem`, `context`, `rag`). Override precedence:

1. `--config <path>`
2. `$ARIVE_CONFIG`
3. `./arive.config.json`
4. built-in defaults

A path given through `--config` or `$ARIVE_CONFIG` must exist: a typo fails startup with `Config file not found: …` instead of silently running on defaults. `./arive.config.json` stays optional. A bare `--config`/`-c` with no path is likewise fatal (`[arive] fatal: --config requires a path`, exit 1) instead of starting the gateway on defaults.

Copy [`arive.config.example.json`](arive.config.example.json) to `arive.config.json` to customize. Downstream entries merge by `namespace`, so you only specify what changes. Relative `memory.dbPath`, `rag.dbPath`, and `compression.storeDir` values resolve against the directory of the config file that supplied them, so the same file means the same corpus wherever the gateway is started; paths from `ARIVE_*` environment variables stay relative to the working directory because they are applied afterwards.

Environment variables:

| Variable                         | Effect                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ARIVE_CONFIG`                   | Config file path.                                                                                                       |
| `ARIVE_ENABLE` / `ARIVE_DISABLE` | Comma-separated namespace allow/deny lists. Naming the same namespace in both is a startup error, not a silent disable. |
| `ARIVE_COMPRESS`                 | `0` disables compression entirely.                                                                                      |
| `ARIVE_COMPRESS_THRESHOLD`       | Token threshold for compression.                                                                                        |
| `ARIVE_MEMORY_DB`                | SQLite memory path (default `.arive/memory.db`).                                                                        |
| `ARIVE_RAG_DB`                   | SQLite retrieval index path (default `.arive/rag.db`).                                                                  |
| `ARIVE_SEARCH_MAX_RESULTS`       | Default ripgrep result cap.                                                                                             |
| `ARIVE_LOG`                      | `error`, `warn`, `info` (default), `debug`; stderr only.                                                                |

Disable a downstream to use its local adapter:

```json
{ "downstreams": [{ "namespace": "search", "enabled": false }] }
```

Enable the real ripgrep server instead:

```json
{ "downstreams": [{ "namespace": "search", "enabled": true }] }
```

Tune the retrieval index — every field is optional, and the default provider is offline:

```json
{
  "rag": {
    "chunkChars": 1200,
    "chunkOverlapChars": 200,
    "maxFiles": 20000,
    "defaultTopK": 8,
    "maxPerFile": 3,
    "embeddings": { "provider": "ollama", "model": "nomic-embed-text" }
  }
}
```

`rag.embeddings.provider` accepts `none` (default), `ollama`, or `openai`. Ollama defaults to `http://127.0.0.1:11434`; the OpenAI-compatible endpoint defaults to `https://api.openai.com/v1` and reads its key from `rag.embeddings.apiKeyEnv` (default `OPENAI_API_KEY`) on every request. Set `baseUrl` to point at any compatible server. Switching models over an existing index requires `rag_index` with `force: true`, otherwise the gateway refuses to mix vectors from two models.

### Formal verification

The `verify_*` tools invoke Lean binaries that the user installs; ARIVE never downloads or installs toolchains. Install Lean and Lake from <https://lean-lang.org/install/>. Override the binary names or paths with `ARIVE_LEAN_BIN` and `ARIVE_LAKE_BIN`; blank values fall back to `lean` and `lake`.

`verify_status` checks toolchain availability and versions. `verify_init` scaffolds a minimal Lean test project (`lean-toolchain`, `lakefile.lean`, `Test.lean`) under `path`, creating only files that are missing and never overwriting existing ones. `verify_statement` elaborates a theorem/lemma/example declaration or bare proposition with a temporary `sorry` proof, so syntax and type errors surface before writing the proof; pass `path` and `imports` to check against an existing Lake project. `verify_lean` checks any Lean file or Lake project, regardless of the language the proof models, and reports any `declaration uses 'sorry'` warning as `ok: false`.

The repository ships its own Lean checker in `lean/` (`lean/RepoChecks.lean`, built by `lean/lakefile.lean`). With Lean and Lake on `PATH`, `bun run check:lean` runs it: it validates repository invariants (required files, package version consistency across `package.json` / `src/core/version.ts` / `arive.config.example.json` / `CHANGELOG.md`, skill frontmatter, `grill-me` provenance) and then runs `bun run verify` (typecheck, tests, coverage gate). The check is optional and separate from `bun run verify`, so the TypeScript workflow does not require Lean.

## Client configuration

ARIVE works with any MCP client. The preferred agent harness is [pi](https://pi.dev/): `arive install --with-rules` auto-detects it, registers the gateway in `~/.pi/agent/mcp.json`, and writes pi's managed guard extension and rules file.

Install first:

```bash
# master
bun add -g github:sixtysixx/ARIVE --no-cache
# beta
bun add -g github:sixtysixx/ARIVE#beta --no-cache
```

Then configure your MCP client:

```json
{
  "mcpServers": {
    "arive": {
      "command": "bun",
      "args": ["run", "arive"],
      "env": { "ARIVE_LOG": "info" }
    }
  }
}
```

For a local checkout instead, point at the entry file:

```json
{
  "mcpServers": {
    "arive": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/ARIVE/src/index.ts"],
      "env": { "ARIVE_LOG": "info" }
    }
  }
}
```

## Docker

```bash
docker build -t arive .
docker run -i --rm \
  -v "$PWD:/workspace" \
  -w /workspace \
  arive
```

The image bundles git and ripgrep. Downstream servers are fetched at runtime with `bun x`, so the container needs network access unless you pre-install them. Always pass `-i` and keep stdout clean — it is the MCP transport.

## Tests

```bash
bun test
bun run tsc
bun run check:lean   # optional: requires Lean and Lake on PATH
```

Coverage includes reversible compression and eviction, disk-retention pruning and failed-spill reporting, error passthrough, config merging, validation, env conflicts and config-relative path anchoring, namespace routing and collisions, `configured`/`usable` health, staged discovery with a hung downstream, reconnect cooldown, terminal client close, request cancellation, memory drawer identity across halls, LIKE escaping, search truncation reporting, `runCommand` outcomes, nested-argument guard coverage and unevaluated blocks, chunking and line-range round-trips, incremental and pruned RAG indexing, embedding width and ranking-bound reporting, the forget/index guard, hybrid BM25/vector fusion with a failing and a fake HTTP embedding provider, the debug composite in degraded and DAP-enabled modes (including termination), a real subprocess MCP handshake against a fixture server, and an end-to-end stdio boot that lists tools, announces late discovery, routes a namespaced call, compresses an oversized search payload, and retrieves it losslessly.

## Project layout

```text
src/
  index.ts                 # stdio server, namespaced dispatch, compression middleware
  core/
    config.ts              # defaults, merge, env overrides, validation
    registry.ts            # aggregation, prefixing, routing, capability lookup
    mcp-client.ts          # lazy downstream client, timeouts, reconnect
    compressor.ts          # reversible ctx: store and result middleware
    exec.ts                # spawn wrapper for ripgrep
    results.ts, log.ts     # result helpers and stderr logging
  local/
    context.ts search.ts memory.ts index.ts
    rag/                   # chunker, embeddings, FTS5 store, tools
  pipelines/
    index.ts               # arive_reasoned_debug
tests/                     # unit suites, fixtures, and a stdio end-to-end test
lean/
  RepoChecks.lean          # repository invariants + bun run verify
  lakefile.lean            # Lake executable target: repochecks
```

## Operational and security notes

- **Downstream failures are contained.** A missing or misconfigured server marks its namespace unavailable; `arive_status` shows the error and the gateway keeps serving. A failed spawn or a crashed child is not retried for 30 seconds (`retryInMs`), so discovery stays cheap; an explicit tool call retries immediately. A shutdown `close()` is terminal: `arive_status.downstreams.*` reports `closed: true` and later calls fail instead of respawning the child.
- **Timeouts cancel.** `connectTimeoutMs` and `callTimeoutMs` are enforced by the MCP request layer, so a hanging request is aborted instead of lingering.
- **The composite discovers capabilities, not fixed schemas.** It looks for candidate tool names advertised by a namespace. If a server names things differently, the step is skipped with the failure detail — configure a matching server rather than expecting a hard-coded call to work.
- **Compression refs live in server memory** unless `compression.storeDir` is set; the envelope's `durable` flag reports whether the disk write actually succeeded, so a failed spill is visible rather than implied.
- **Search results respect `.gitignore`** because ripgrep is invoked with its defaults.

## License

MIT

## Credits

See [CREDITS.md](./CREDITS.md).

## Acknowledgements

Symbol-level tooling inspired by [Serena](https://github.com/oraios/serena) and fast cached Windows shell/web fetch tooling inspired by [fastsh](https://github.com/QwinkleTee/fastsh) — see [CREDITS.md](./CREDITS.md).

## Web search

`web_search` searches the public web via keyless providers with sequential fallback (Keenable, DuckDuckGo, Startpage, Mojeek, Ecosia, Hacker News, Parallel); `read_url` fetches a known URL as clean Markdown via Jina Reader with local fallback. The Parallel provider uses Parallel's free keyless MCP endpoint (`https://mcp.parallel.ai/mcp`, `web_search`) with SSE/JSON response parsing; anonymous requests are rate-limited but never billed, and `PARALLEL_API_KEY` is optional for higher limits. Env vars: `WEB_KEYLESS`, `WEB_SEARCH_CHAIN`, `WEB_SEARCH_TIMEOUT_MS`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `FIRECRAWL_BASE_URL`, `PERPLEXITY_API_KEY`, `PARALLEL_API_KEY`, `JINA_API_KEY`, `WEB_GOOGLE_BROWSER_PATH`. Privacy: keyless mode sends queries to third-party endpoints (Keenable, Parallel, Jina, search engines); `WEB_KEYLESS=false` restricts to credentialed providers plus local `read_url` fallback.
