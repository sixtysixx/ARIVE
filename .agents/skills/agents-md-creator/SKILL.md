---
name: agents-md-creator
description: "Creates an AGENTS.md (or equivalent agent-recognized markdown file such as CLAUDE.md, .cursorrules, or .github/copilot-instructions.md) that coding agents automatically read. Prompts the agent to use ARIVE tools and to research online for the best solution when available. Use when bootstrapping a repo, onboarding agents, or standardizing agent guidance. Not for editing README or API docs."
version: 1.0.0
---

# Agent-Recognized Markdown Creator

Creates a markdown file that coding agents automatically discover and read, instructing them to use ARIVE and to research online for the best available solution. Keep the generated file short and actionable; agents read it on every task.

## Recognized files (in priority order)

1. `AGENTS.md` (root) — universal; read by most agents (omp, Codex, Claude Code, Cursor, Copilot).
2. `CLAUDE.md` (root) — Claude Code.
3. `.cursorrules` / `.cursor/rules/*.mdc` — Cursor.
4. `.github/copilot-instructions.md` — GitHub Copilot.
5. `CONTRIBUTING.md` — fallback human/agent guidance.

Prefer `AGENTS.md` unless the user targets a specific agent.

## Workflow

1. **Detect project context.** Read the manifest and docs before writing:
   - Manifests/task files: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Makefile`, CI config.
   - Existing `README.md`, `AGENTS.md`, `CLAUDE.md` (merge, do not clobber).
   - Identify language, framework, test runner, linter, build tool, and the real verification commands.
2. **Determine the target file.** Default to `AGENTS.md` at the repo root. If the user targets a specific agent, use its recognized file from the list above.
3. **Generate the required sections.** Fill in real commands and conventions from the repo, not placeholders:

   ```markdown
   # AGENTS.md

   ## Project

   <one-line description + stack>

   ## Commands

   - Build: `<cmd>`
   - Test: `<cmd>`
   - Lint/Typecheck: `<cmd>`

   ## Conventions

   <bullets: imports, naming, style, module resolution>

   ## Architecture

   <key dirs/modules, data flow>

   ## Agent Instructions

   - Use ARIVE tools before ad-hoc exploration (see ARIVE Usage).
   - For non-trivial or unfamiliar tasks, research online and cite sources.
   - Run the project's lint/typecheck/tests before declaring done.
   - Do not fabricate output; verify claims.
   ```

4. **Always include the ARIVE usage block.** List only tools that exist in the current gateway; check with `arive_capabilities` when unsure:

   ```markdown
   ## ARIVE Usage

   - `search_query` / `search_files`: locate literal strings and files.
   - `lsp_*` (`get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `get_diagnostics`): navigate and edit symbols.
   - `rag_index` + `rag_query`: retrieve passages by concept from an indexed corpus.
   - `mem_recall` / `mem_remember`: persist durable decisions and findings.
   - `sh_run` / `sh_run_batch` / `sh_session`: run shell commands and tests.
   - `web_search` / `read_url`: research current docs and APIs online.
   - `verify_status` → `verify_init` → `verify_statement` → `verify_lean`: check Lean toolchains and proofs when relevant.
   - `arive_guard`: check generated text against guard rules.
   - `context_compress` / `context_retrieve`: handle oversized outputs losslessly.
   ```

5. **Always include the online research block.**

   ```markdown
   ## Online Research

   - For unfamiliar APIs, frameworks, or error messages, search the web first.
   - Prefer official docs, RFCs, and primary sources; cite URLs.
   - Cross-check multiple sources before adopting a solution.
   ```

6. **Write the file.** Use `write` for a new file. For an existing file, merge sections and preserve user-authored content; never delete unrelated content. Point to other agent files instead of duplicating when they must stay in sync.

## Verification

Before finishing, confirm:

- [ ] The file exists at the expected path and keeps pre-existing user content.
- [ ] Required sections are present: Project, Commands, Conventions, Architecture, Agent Instructions, ARIVE Usage, Online Research.
- [ ] Commands are real commands from the repo's manifest or docs (not guessed).
- [ ] The text mentions ARIVE and online research so the directives survive edits.
- [ ] The file stays under about 200 lines.

## Rules

- Read the repo first; do not invent commands, structure, or conventions.
- Prefer `AGENTS.md` unless the user targets a specific agent.
- Keep the generated file concise: short sections, imperative language, no filler.
- Update the file when commands or conventions change; if multiple agent files exist, keep them in sync or cross-reference them.
