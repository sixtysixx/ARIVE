---
name: codebase-overview
description: "Comprehensive codebase audit focusing on performance, outdated dependencies, better library alternatives, and CodeRabbit-style review. Outputs findings only (no auto-fixes) to both response and a markdown file."
version: 1.0.0
---

# Codebase Overview & Review

Perform an exhaustive review of the entire codebase focusing on performance improvements, dependency updates, better library alternatives, and general code quality. This skill complements `codebase-auditor` which handles dead code, unused deps, logical bugs, mock data, and spelling errors.

## Workflow

1. **Check for existing report**: Look for `.agent/overview.md`. If it exists and is recent (less than 7 days old), offer to show the cached version instead of re-running. If user confirms, read and display the file.

2. **Repository discovery**:
   - Identify languages used (via file extensions, build files like `package.json`, `Cargo.toml`, `go.mod`, `requirements.txt`, etc.)
   - Read `README.md`, `CONTRIBUTING.md`, or similar docs for project-specific conventions
   - Check `.gitignore` to understand what's intentionally excluded

3. **Dependency analysis**:
   - For each dependency file (`package.json`, `Cargo.toml`, `go.mod`, `requirements.txt`, etc.):
     - Extract current versions
     - Use web search to check for newer versions
     - Note major/minor/patch differences
     - Flag deprecated or unmaintained packages
   - Research alternatives for each dependency:
     - Search for "better alternative to <package>"
     - Compare features, performance, maintenance status
     - Note pros and cons of switching

4. **Performance review**:
   - Use `get_diagnostics` to check for compile/type errors
   - Look for obviously inefficient patterns:
     - Nested loops that could be optimized
     - Repeated calculations
     - Synchronous operations that could be async
     - Large data structures passed by value
   - Check if tests exist and measure any existing benchmarks

5. **Code quality review**:
   - Run language-specific linters/checkers via `sh_run`:
     - TypeScript/JavaScript: `npm run lint`, `npx tsc --noEmit`
     - Python: `ruff check .`, `mypy .`
     - Go: `golangci-lint run`
     - Rust: `cargo clippy`
   - For each finding, determine severity (CRITICAL/WARNING/SUGGESTION)

6. **Output**:
   - Write findings to `.agent/overview.md` with structured format:
     ```markdown
     # Codebase Overview Report

     Generated: <timestamp>

     ## Summary

     - Languages: <list>
     - Files analyzed: <count>
     - Critical issues: <count>
     - Warnings: <count>
     - Suggestions: <count>

     ## Dependency Analysis

     ### <DependencyFile>

     | Package | Current | Latest | Update Type | Notes |
     | ------- | ------- | ------ | ----------- | ----- |

     ### Library Alternatives

     #### <PackageName>

     - **Current**: <name>, version X
     - **Alternative**: <name>, version Y
     - **Pros**: ...
     - **Cons**: ...
     - **Recommendation**: Switch / Stay

     ## Performance Suggestions

     - <file>:<line> - Description of issue and potential improvement

     ## Code Quality Findings

     | Severity | Confidence | File:Line | Issue | Suggested Fix |
     | -------- | ---------- | --------- | ----- | ------------- |

     ## Checks Run

     - `<command>` → pass/fail/n/a
     ```
   - Return the same content in the response

## Rules

- This skill outputs findings only; do NOT apply any fixes automatically.
- If the user asks to fix something, use `codebase-auditor` or other appropriate skills.
- Keep output concise but comprehensive.
- Never fabricate line numbers, test results, or dependency versions without verification.
- Use ARIVE tools (`get_diagnostics`, `search_query`, `rag_query`) for code investigation when possible.
- Use web search to verify current package versions and find alternatives.
