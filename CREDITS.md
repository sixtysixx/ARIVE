# Credits

- **Agent-recognized markdown pattern** — the `agents-md-creator` skill: the convention that a repository's `AGENTS.md` is a machine-readable, agent-first document (project overview, architecture and data flow, key directories, development commands, code conventions, important files, runtime/tooling preferences, testing/QA, and tool-routing rules) rather than prose written for humans. ARIVE follows this pattern twice over: it ships a bootstrap template that instructs the agent to inspect an unfamiliar codebase and generate a tailored `AGENTS.md`, and it reports live `AGENTS.md` status (exists / missing / still the bootstrap stub) through `arive_capabilities` so a client session knows whether to read the guide or generate one.
- **Anti-slop code skills** — <https://github.com/miqdadbadjuber/anti-slop> and <https://github.com/dmmulroy/anti-slop>: the vendored code-focused skills (`antislop-code` and `install-anti-slop`) covering comment hygiene for code (remove generic AI-slop comments, keep the valuable ones, never touch the code) and installation/updating of the vendored Oxlint anti-slop plugin. UI, copy, and layout skills are not vendored. Installed skills are advertised in the gateway instructions and fetched on demand via `skills_read` / `skills_search` / `skills_fetch`.
- **Grill-me skill** — <https://github.com/mattpocock/skills> (MIT): the vendored `grill-me` skill adapts the upstream `grilling` interview protocol into a single self-contained `SKILL.md` (design-tree frontier rounds, recommended answers, agent-side fact-finding); the upstream `grill-me` delegator and sibling skills are not vendored.
- **MCP builder skill** — <https://github.com/anthropics/skills> (Apache-2.0; see `.agents/skills/mcp-builder/LICENSE.txt`): the vendored `mcp-builder` skill with its `reference/` implementation guides, evaluation scripts, and license. Emoji markers in the skill text, evaluation guide, and evaluation script were replaced with plain ASCII labels, and `npx`/`npm` examples were switched to `bunx`/`bun`.
- **Skill creator skill** — <https://github.com/anthropics/skills> (Apache-2.0; see `.agents/skills/skill-creator/LICENSE.txt`): the eval, iteration, blind-comparison, and description-optimization workflow merged into ARIVE's interview-first `skill-creator`; ARIVE frontmatter rules, self-contained steps, and reporting conventions are kept.
- **Brainstorming, executing-plans, and find-skills skills** — adapted from the Agent Skills ecosystem: `brainstorming` and `executing-plans` from the `superpowers` skill collection (<https://github.com/obra/superpowers>, MIT), with ARIVE branch, workspace, and ledger conventions in place of the upstream helper skills and scripts; `find-skills` from the Skills CLI (<https://github.com/vercel-labs/skills>, MIT), using `bunx skills` for ARIVE's Bun toolchain.

## Inspiration

- **headroom** (`headroomlabs-ai/headroom`): Local, reversible context compression. The model for ARIVE's `context_*` namespace and its compression envelope: oversized tool output is replaced by a short `ctx:` reference, the original payload is retained losslessly in a local store, and `context_retrieve` recovers it exactly. Compression is a transport concern, not a summarization step — nothing is discarded, only deferred — and the same envelope wraps oversized results from every namespace, including downstream MCP servers.
- **sequentialthinking** (`modelcontextprotocol/servers/sequentialthinking`): Step-by-step reasoning with reflective backtracking. The upstream server spawned as the `think_*` namespace: numbered thoughts, revision of earlier thoughts, branching from a prior thought, and an explicit `nextThoughtNeeded` signal for when the chain is done. ARIVE aggregates it unchanged behind the `think_` prefix and additionally uses it inside the `arive_reasoned_debug` composite, which interleaves sequential-thinking steps with debugger inspection.
- **ponytail** (`DietrichGebert/ponytail`): Lazy senior dev mode rulesets, skills, and plugins. The source of the vendored prompt-pattern library served by `list_patterns` / `render_pattern` and the reasoning strategies served by `list_strategies` / `apply_strategy`: terse, opinionated working rulesets (shortest-diff-first, deletion over addition, boring over clever) that an agent loads by name instead of re-deriving them per session. Patterns are token-capped so a listing stays cheap, and `suggest_pattern` routes a task description to the closest matching pattern.
- **codemap** (`JordanCoin/codemap`): Compact structural file tree and dependency flow mapping. The inspiration for ARIVE's orientation-first tooling: `get_symbols_overview` returns a file's or directory's structural outline (symbols, kinds, line numbers) without bodies, so an agent can map a codebase's shape and dependency flow before spending context on implementations — the same "map first, read second" discipline codemap applies to whole trees.
- **mempalace** (`MemPalace/mempalace`): Memory palace-inspired knowledge retention and recall patterns. The model for the `mem_*` namespace's spatial metaphor: durable facts are stored in drawers addressed by wing / room / hall, recalled by free text or by location, and reinforced on access. Idempotent per (wing, room, hall, content) so re-remembering a fact merges tags and updates importance instead of duplicating it, with `mem_stats` reporting drawer, wing, room, and hall counts.

## Semantic code tooling

The symbol-level retrieval and editing tools in this MCP server (symbol outline,
symbol-scoped retrieval, reference lookup, scope-aware rename, and symbol-addressed
body replacement) are directly inspired by and modeled on
[Serena](https://github.com/oraios/serena) by oraios — "the IDE for your coding agent."

Serena's agent-first tool design — operating at the symbol level, exploiting
relational structure, and addressing edits by name rather than line number — is
the pattern this implementation follows.

Note on licensing: Serena is licensed per component. Its LSP abstraction layer
(`SolidLSP`) is MIT; the Serena application is GPL-3.0-or-later. This
implementation is independently written against the Language Server Protocol and
does not vendor Serena source, but the design debt is real and is acknowledged
here.

## Fast cached shell & structural web fetch

The in-process POSIX runner (`sh_run`, `sh_run_batch`, `sh_session`), 64 MB workspace file cache, 150 ms orphan-pipe drain, structural web fetch distillation, and `arive install --with-rules` host integration are inspired by [fastsh](https://github.com/QwinkleTee/fastsh) (MIT).

## Keyless web search & URL reading

The provider-selection and reader-separation architecture behind `web_search` and `read_url` (sequential provider fallback, Jina Reader with local fallback) is modeled on [oh-my-pi](https://github.com/can1357/oh-my-pi) (`crates/web/src/{reader,remote,select,dom}.rs`). Implemented natively in TypeScript; no upstream code vendored.

Keyless search endpoints used at runtime: Keenable, DuckDuckGo, Startpage, Mojeek, Ecosia, Hacker News (Algolia), Parallel, and Jina Reader. Credentialed providers (Exa, Firecrawl, Perplexity) are called only with user-supplied API keys.
