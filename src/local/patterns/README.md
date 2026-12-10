# Patterns

This directory contains the library's largest category: ~270 fabric-style patterns, each a self-contained directory named in `snake_case` holding one or more prompt files.

## Layout

```
patterns/<name>/
├── system.md    # required: role, instructions, constraints
└── user.md      # optional: per-pattern user prompt template
└── README.md    # optional: one-page usage doc (present on some patterns)
```

## Conventions

- Directory names are `snake_case` (`summarize_pull_requests`, not `summarize-pull-requests`)
- `system.md` is the source of truth for what the pattern does; `user.md` follows the optional input/output template
- Patterns are pipeline building blocks: many are designed to be piped through one another or combined with strategies in `strategies/`

## Documentation

- `pattern_explanations.md` - One-line summary of every pattern
- `suggest_pattern/` - Meta-pattern that recommends a pattern for a given task description

---

_Add a new pattern as `patterns/<snake_case_name>/system.md` plus the README, if you want it documented._
