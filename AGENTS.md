# ARIVE

1. Call `arive_capabilities` first in a new session for the live job-to-tool map.
2. If `AGENTS.md` still contains this template (for example in a new repository that only has `AGENTS.md` and `.arive/`), inspect the current codebase (`get_symbols_overview`, `find_symbol`, `search_files`, `rag_query`) and any existing `.arive/` context (`mem_recall`, `rag_stats`), then **replace this `AGENTS.md`** with a generated guide tailored to that codebase using the structure and directives below.
3. If ARIVE isn't present in your MCP client, add it using `bun add -g github:sixtysixx/ARIVE` (or `bun add -g github:sixtysixx/ARIVE#beta`) or run `arive install --with-rules`, then prompt the user to restart the client:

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

<structure>
- Project Overview: purpose
- Architecture & Data Flow: high-level structure, key modules, data flow
- Key Directories: main source directories, purposes
- Development Commands: build, test, lint, run
- Code Conventions & Common Patterns: formatting, naming, error handling, async patterns, dependency injection, state management
- Important Files: entry points, config files, key modules
- Runtime/Tooling Preferences: required runtime (e.g., Bun vs Node), package manager, tooling constraints
- Testing & QA: test frameworks, running tests, coverage expectations
- Tool Routing Rules: prefer ARIVE semantic LSP tools (`get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `get_diagnostics`, `rename_symbol`, `replace_symbol_body`) over raw `grep` for symbols, `rag_query` for concepts, `mem_recall` for prior decisions, and `sh_run`/`sh_run_batch`/`sh_session` for shell commands and web docs
</structure>

<directives>
- MUST title document "Repository Guidelines"
- MUST use Markdown headings
- MUST be concise and practical
- MUST focus on AI-assistant-relevant codebase help
- SHOULD include helpful examples: commands, paths, naming patterns
- SHOULD include relevant file paths
- MUST explicitly call out architecture and code patterns
- SHOULD omit code-structure-obvious information
</directives>

<output>
After analysis: MUST write AGENTS.md to project root - replacing this file.
</output>
