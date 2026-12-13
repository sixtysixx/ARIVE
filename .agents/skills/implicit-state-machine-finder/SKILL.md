---
name: implicit-state-machine-finder
description: >-
  Find implicit state machines in a codebase: flags, nullable fields, and status strings
  that together act as state. Read-only audit. Lists features, involved files, state
  variables, possible states/transitions, impossible-but-allowed combinations, risk, and
  a one-line fix. Sort by risk. Skip truly independent boolean pairs. Use ARIVE.
version: 1.0.0
---

# Implicit State Machine Finder

Read-only audit. Do not change any code.

## Workflow

1. Use ARIVE `search_query`/`search_files` to locate candidate state-bearing code:
   - booleans named `is*`, `has*`, `can*`, `loading`, `error`, `ready`, `done`
   - nullable fields (`x?: T`, `x | null`, `x | undefined`)
   - status strings/enums (`status`, `state`, `phase`, `step`)
2. Group by feature/module; identify files involved.
3. For each group, enumerate the state variables and the states they imply.
4. Enumerate transitions (which code paths flip which variables).
5. Find combinations that should be impossible but are not guarded.
6. Assign risk (high/medium/low) and a one-line fix idea.
7. Sort by risk descending. Skip boolean pairs that are truly independent.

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

## Rules

- Read only. No edits.
- Use ARIVE tools first.
- Skip independent booleans.
