---
name: implicit-state-machine-finder
description: "Finds implicit state machines in a codebase: flags, nullable fields, and status strings that together act as state. Read-only audit that lists features, files, state variables, states, transitions, impossible-but-allowed combinations, risk, and a one-line fix, sorted by risk. Use when asked to audit state handling, flag combinations, or loading/error logic. Uses ARIVE. Not for implementing fixes."
version: 1.0.0
---

# Implicit State Machine Finder

Read-only audit. Do not change any code.

## Workflow

1. Locate candidate state-bearing code with ARIVE `search_query` / `search_files`:
   - booleans named `is*`, `has*`, `can*`, `loading`, `error`, `ready`, `done`
   - nullable or optional fields (`x?: T`, `x | null`, `x | undefined`)
   - status strings or enums (`status`, `state`, `phase`, `step`)
2. Group the findings by feature or module and record the files involved. Use `get_symbols_overview` / `find_symbol` to confirm how each variable is read and written; use `find_referencing_symbols` when a variable crosses files.
3. For each group, enumerate the state variables and the states they imply.
4. Enumerate transitions: which code paths flip which variables, and in what order.
5. Find combinations that should be impossible but are not guarded (for example `loading && error`, `ready` without data, or `done` before start).
6. Assign risk (`high` / `medium` / `low`) and a concrete one-line fix idea. Sort by risk descending. Skip boolean pairs that are truly independent.

## Output format (per machine)

```
### <Feature> — <files>
State vars: <list>
States: <list>
Transitions: <list>
Impossible combo allowed: <combo>
Risk: high|medium|low
Fix: <one line>
```

If no implicit state machine exists, say so and list the candidate areas checked.

## Rules

- Read only. No edits unless the user explicitly asks for fixes after the audit.
- Use ARIVE semantic tools for symbols and concepts before raw grep; use `search_query` only for literals.
- Ground every impossible combination in a concrete code path or file:line.
- Skip independent boolean pairs; report only variables that interact as state.
