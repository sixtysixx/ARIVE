---
name: agents-md-creator
description: >-
  Create an AGENTS.md (or equivalent agent-recognized markdown file such as CLAUDE.md,
  .cursorrules, .github/copilot-instructions.md) that coding agents automatically read.
  Prompts the agent to use ARIVE and to research online for the best solution(s) whenever
  available. Use when bootstrapping a repo, onboarding agents, or standardizing agent guidance.
version: 1.0.0
---

# Agent-Recognized Markdown Creator (`agents-md-creator`)

Creates a markdown file that coding agents automatically discover and read, instructing them
to leverage ARIVE and to research online for the best available solutions.

---

## Recognized Files (in priority order)

1. `AGENTS.md` (root) — universal; read by most agents (omp, Codex, Claude Code, Cursor, Copilot).
2. `CLAUDE.md` (root) — Claude Code.
3. `.cursorrules` / `.cursor/rules/*.mdc` — Cursor.
4. `.github/copilot-instructions.md` — GitHub Copilot.
5. `CONTRIBUTING.md` — fallback human/agent guidance.

Prefer `AGENTS.md` unless the user targets a specific agent.

---

## Core Directives

1. **ARIVE-first**: Instruct the agent to use ARIVE tools (search, rag, mem, fable, guard, context, lsp, dap) before ad-hoc exploration.
2. **Research online**: Instruct the agent to search the web for best practices/solutions when a task is non-trivial or unfamiliar, citing sources.
3. **Project-specific**: Capture build/test/lint commands, conventions, architecture, and constraints from the actual repo.
4. **Concise & actionable**: Short sections, imperative language, no filler.

---

## Workflow

### 1. Detect project context

- Read `package.json` / `pyproject.toml` / `Cargo.toml` / `go.mod` / `Makefile` for commands.
- Read existing `README.md`, `AGENTS.md`, `CLAUDE.md` if present (merge, don't clobber).
- Identify language, framework, test runner, linter, build tool.

### 2. Determine target file

- Default `AGENTS.md` at repo root.
- If user specifies agent/tool, use its recognized file.

### 3. Generate content with required sections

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

- Use ARIVE for code search (search_query/search_files), retrieval (rag_query), memory (mem_recall/mem_remember), planning (fable_plan), and verification (fable_judge) before ad-hoc exploration.
- For non-trivial or unfamiliar tasks, research online (web_search) for best practices and cite sources; prefer primary/official docs.
- Run the project's lint/typecheck/tests before declaring done.
- Do not fabricate output; verify claims.
```

### 4. ARIVE usage block (always include)

```markdown
## ARIVE Usage

- `search_query` / `search_files`: locate code.
- `rag_index` + `rag_query`: retrieve from indexed corpus.
- `mem_recall` / `mem_remember`: durable decisions/findings.
- `fable_method` → `fable_plan` → `fable_judge`: plan and verify work.
- `arive_guard`: check generated text against rules.
- `context_compress` / `context_retrieve`: handle oversized outputs.
```

### 5. Online research block (always include)

```markdown
## Online Research

- For unfamiliar APIs, frameworks, or error messages, search the web first.
- Prefer official docs, RFCs, and primary sources; cite URLs.
- Cross-check multiple sources before adopting a solution.
```

### 6. Write file

- Use `write` for new file; for existing, merge sections preserving user content.
- Never delete unrelated content.

---

## Verification

- Confirm file exists at expected path.
- Confirm required sections present (Project, Commands, Conventions, Agent Instructions, ARIVE Usage, Online Research).
- Run a quick grep for "ARIVE" and "research" to ensure directives included.

---

## Notes

- Keep under ~200 lines; agents read these on every task.
- Update when commands/conventions change.
- If multiple agent files exist, keep them in sync or point one to the other.
