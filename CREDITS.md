# Credits

- Agent-recognized markdown pattern: `agents-md-creator` skill.
- Anti-slop skills: <https://github.com/miqdadbadjuber/anti-slop>, <https://github.com/dmmulroy/anti-slop>.

## Inspiration

- **headroom** (`headroomlabs-ai/headroom`): Local, reversible context compression.
- **sequentialthinking** (`modelcontextprotocol/servers/sequentialthinking`): Step-by-step reasoning with reflective backtracking.
- **ponytail** (`DietrichGebert/ponytail`): Lazy senior dev mode rulesets, skills, and plugins.
- **codemap** (`JordanCoin/codemap`): Compact structural file tree and dependency flow mapping.
- **mempalace** (`MemPalace/mempalace`): Memory palace-inspired knowledge retention and recall patterns.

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
