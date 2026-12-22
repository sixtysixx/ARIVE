---
name: commit-reviewer
description: "CodeRabbit-style review of git commits: per-commit walkthrough and severity-ranked findings with file:line and concrete fixes. Read-only unless asked to apply. Use ARIVE."
version: 1.0.0
---

# Commit Reviewer

Review git commits like a CodeRabbit reviewer: explain the intent, walk the diff, then report grounded findings ranked by severity with exact locations and fixes.

Read-only by default. Never edit code, amend commits, or push unless the user explicitly asks you to apply fixes.

## Selecting targets

Interpret the request as one of:

- **No target** -> review `HEAD` (the most recent commit).
- **A commit ref** (`<sha>`, tag, branch) -> review that single commit.
- **A range** (`<a>..<b>` or `<a>...<b>`) -> review every commit in the range, then add a combined summary.
- **Uncommitted work** (`--staged`, `--working`, "my changes") -> review the matching `git diff` instead of a commit.

If the working tree is dirty while reviewing a commit, note that extra uncommitted changes exist and keep them out of scope.

## Workflow (per commit)

1. **Collect metadata.** Use `sh_run` to run `git show --format=fuller --stat <sha>` and `git log --oneline <range>`. Confirm the commit exists and record its subject, author, and file list.
2. **Read the diff.** Run `git show --format= --find-renames -p <sha>` (or `git diff --find-renames` for uncommitted work). Note whether the diff matches the commit message; call out mismatches.
3. **Map impact beyond the diff.**
   - Changed source files: run `get_diagnostics` on them, falling back to the project's own compiler, typechecker, or linter when a language server is unavailable.
   - Exported/renamed symbols: use `find_symbol` and `find_referencing_symbols` to catch broken callers, stale imports, or missed updates.
   - Related subsystems or prior decisions: use `rag_query` and `mem_recall` before claiming something is unused, undocumented, or intentional.
   - Tests: check that each behavior change or new branch has a test and meets the repository's coverage policy from its docs or CI config.
4. **Check repository invariants** (from `AGENTS.md`, `CONTRIBUTING`, or CI config) when the diff touches them:
   - Follow the repository's documented conventions for typing, errors, formatting, and architecture.
   - Keep registration, routing, and dispatch in the project's single documented place.
   - Update generated files, schemas, and manifests alongside the source that produces them.
   - Update docs, changelog, and version files together when a release-facing change requires it.
   - Validate any skill, plugin, or asset metadata changed by the diff.
5. **Run checks when feasible.** Discover the project's verification commands from its docs, manifest, task runner, or CI config instead of assuming a toolchain. Prefer scoped tests, typecheck, lint, or build for the changed paths first; for broad, release-facing, or shared-core changes run the full project verification. Report the exact commands and outcomes; never claim a check passed without running it.
6. **Review each hunk** for:
   - **Correctness:** logic errors, off-by-one, inverted conditions, missing or unset values, async ordering and races, resource leaks (handles, temp files, sessions).
   - **Security:** command injection, path traversal, SSRF guards, secret exposure, unsafe deserialization, escaping.
   - **Robustness:** error handling, timeouts, truncation, platform differences (path styles, line endings, env vars), large inputs.
   - **Contracts:** breaking changes to public APIs, schemas, config validation, CLI flags, protocol or output shapes, extension metadata.
   - **Tests:** missing edge cases, vacuous assertions, mocks that hide the real path, coverage gaps.
   - **Style:** only when it affects correctness or contradicts documented conventions; do not restate formatter output.
7. **Separate scope.** Findings must be caused or exposed by the reviewed change. Pre-existing issues outside the diff belong in a short "Out of scope" note and only when they make the change unsafe.

## Severity rubric

- **CRITICAL** — broken behavior, security hole, data loss, guaranteed CI or coverage-gate failure.
- **WARNING** — likely bug, missing edge case, contract or consistency risk, fragile platform behavior.
- **SUGGESTION** — worthwhile improvement, clarity, extra test, minor hardening.

Include confidence (`high` / `medium` / `low`). Drop speculative low-confidence nits; keep a low-confidence CRITICAL only when the impact is severe.

Every finding needs:

- exact location (`path:line`, line numbers from the reviewed commit),
- the failure scenario,
- a concrete fix (snippet, diff sketch, or exact instruction).

## Output format

Single commit:

```
## Commit <short-sha> — <subject>

**Intent:** <one sentence combining message and diff>
**Files:** <n> changed (+<adds>/-<dels>)
**Verdict:** APPROVE | APPROVE WITH NITS | REQUEST CHANGES

### Walkthrough
- `<file or group>`: <what changed and why it matters>

### Findings
| Severity | Confidence | Location | Issue | Suggested fix |
|---|---|---|---|---|
| CRITICAL | high | `path/to/file:42` | ... | ... |

### Checks run
- `<cmd>` -> pass | fail | not run (<reason>)
```

Range review: repeat the single-commit section for each commit, then append:

```
## Combined review <a>..<b>
**Verdict:** APPROVE | APPROVE WITH NITS | REQUEST CHANGES

### Cross-cutting findings
- ...

### Suggested follow-ups
- ...
```

When there are no findings, still state the verdict, the checks run, and the residual risk.

## Applying fixes (only when asked)

If the user asks to apply the review:

1. Apply the smallest targeted change for each accepted finding.
2. Use semantic edits (`replace_symbol_body`, `insert_before_symbol`, `insert_after_symbol`, `rename_symbol`) for symbol-level changes.
3. Re-run the affected tests, typecheck, and lint; report what changed and what still fails.
4. Leave unaccepted findings untouched and summarized.

## Rules

- Ground every claim in the diff or command output; never invent line numbers, behavior, or test results.
- Prefer ARIVE tools for symbols, concepts, and memory (`get_diagnostics`, `find_symbol`, `find_referencing_symbols`, `rag_query`, `mem_recall`); use `sh_run` for git and test commands.
- If the same issue repeats across commits in a range, report it once at the first occurrence and reference later commits.
- Keep the review proportional: do not pad with praise, restate the full diff, or nitpick unrelated legacy code.
