---
name: skill-creator
description: "Creates or revises an Agent Skill (SKILL.md with optional references/, scripts/, and assets/). First runs a frontier-round interview to pin down the task, whether the skill should be repeatable or one-and-done, scope, triggers, and output shape, then drafts and validates the skill against Agent Skills best practices. Use when asked to create a new skill or turn a repeated workflow into a skill. Not for one-off tasks."
version: 1.0.0
---

# Skill Creator

Build portable Agent Skills that trigger reliably and stay cheap in context. The interview comes first: never write `SKILL.md` before the grill frontier is empty and the user confirms the shape.

## Phase 1: Grill the user

Ask before building. Reuse the frontier-round interview from the `grill-me` skill: compute every decision whose prerequisites are settled (the frontier), ask the whole frontier in one round as numbered questions with your recommended answer, wait for answers, then recompute.

Find facts yourself first: inspect the repository, existing skills (`skills_list` / `skills_read`), `AGENTS.md`, and docs with ARIVE tools. Only ask the user for decisions, never for things you can look up.

Ask about these decisions, one frontier round at a time:

1. **Repeatable or one-and-done?** Will this workflow run again across tasks, repos, or sessions? A one-off task should be done directly, not turned into a skill. If the user still wants a skill, confirm why.
2. **Task and trigger.** What does the skill do, in one sentence? What user phrasings, files, or situations should trigger it? What near-miss requests must it _not_ take over from another skill?
3. **Invocation.** Should the model select it automatically (default), or should only the user invoke it (`disable-model-invocation: true`)?
4. **Scope and boundaries.** What inputs and outputs does it own? What is explicitly out of scope? Which existing skills overlap, and how should the boundary be stated in the description?
5. **Procedure and failure modes.** What are the real steps, decision points, validations, stop conditions, and things that have gone wrong before?
6. **Resources.** Does it need only `SKILL.md`, or also `references/` (long docs, schemas, rubrics), `scripts/` (fragile deterministic operations), or `assets/` (templates, output material)? Does it need repo-specific or language-specific commands, or should it discover them?
7. **Verification.** What would a good result look like? Which sample requests should trigger the skill, and which should not?

Stop grilling when the frontier is empty and the user confirms the shared understanding. Only skip the grill when the user explicitly says to; then state every assumption in the final report.

## Phase 2: Draft the skill

1. **Pick the location and name.** Default to `.agents/skills/<name>/SKILL.md` for a project skill (ARIVE also discovers `~/.config/omp/skills`). Use lowercase letters, numbers, and hyphens only, no leading, trailing, or consecutive hyphens, at most 64 characters, and make `name` match the directory exactly.
2. **Write routing-optimized frontmatter.** Keep `description` on one line with quotes: ARIVE's frontmatter parser reads simple `key: value` lines and does not parse YAML block scalars such as `>-`. Write it in the third person and include:
   - what the skill does,
   - concrete triggers and verbs a user would type,
   - boundaries/negative triggers when adjacent skills overlap.
     Keep the description under 1024 characters and put all trigger information there, not in a body "When to use" section.

   ```markdown
   ---
   name: example-skill
   description: "Does X for Y. Use when the user asks to X, mentions Z, or needs W. Not for V."
   version: 1.0.0
   ---
   ```

   Optional standard fields: `license`, `compatibility`, `metadata`, `allowed-tools`, `disable-model-invocation`. Omit fields the skill does not need.

3. **Keep `SKILL.md` lean.** The body is the workflow and navigation layer, under 500 lines. Prefer imperative steps, decision points, and small concrete examples over essays. Assume the model is already capable; add only context it does not have.
4. **Use progressive disclosure.** Move long material out of `SKILL.md` and point to it with a clear "read this when..." pointer:
   - `references/` — long docs, rule catalogs, rubrics, schemas, examples. Keep files one level deep, and add a table of contents to any reference over 100 lines.
   - `scripts/` — deterministic or fragile operations. Tell the agent whether to run the script or read it as reference.
   - `assets/` — output templates and reusable material.
     Use relative forward-slash paths from the skill directory (for example `references/rules.md`).
5. **Structure the body.** Include only what applies: a short overview, numbered workflow steps, output format when the deliverable shape matters, a verification checklist or feedback loop, scope guardrails, and rules. Record what not to do and when to stop.
6. **Respect ARIVE conventions.** Mention specific ARIVE tools only when the skill uses them (for example `skills_list` / `skills_read`, `search_query`, `rag_query`, `sh_run`). If the skill edits code or docs, tell the agent to verify with the project's own commands found in its docs or CI config rather than hardcoding one toolchain.

## Phase 3: Validate and deliver

Run this checklist before finishing:

- [ ] `name` matches the directory and obeys the lowercase/hyphen/length rules.
- [ ] `description` is valid single-line YAML, third person, states what and when, includes negative triggers, and is under 1024 characters.
- [ ] `SKILL.md` is under 500 lines; bulky detail is in one-level-deep `references/`, `scripts/`, or `assets/` files with explicit read/run pointers.
- [ ] Every referenced path exists and uses forward slashes.
- [ ] References over 100 lines have a table of contents.
- [ ] Workflow has ordered steps and a validation or feedback loop where quality matters.
- [ ] At least three should-trigger and three should-not-trigger prompts were considered against the description and nearby skills.
- [ ] The grill decisions (including repeatable vs one-and-done) are reflected in the result; the skill is not a one-off task disguised as a skill.
- [ ] The repo's own checks pass if it validates skill files; confirm discovery with `skills_list` / `skills_read` when available.

## Report format

Report back concisely:

```
Skill: <name> (<path>)
Mode: model-invoked | user-invoked
Repeatable: <why it earns a skill rather than a one-off>
Triggers: <should-trigger examples>
Boundaries: <should-not-trigger examples>
Files: <SKILL.md + references/scripts/assets created>
Validation: <checks run and results>
```

## Rules

- Grill first; do not write files before the user confirms the design. Look up facts, ask only for decisions.
- Do not create a skill for a one-and-done task; say so and offer to do the task directly instead.
- Do not duplicate an existing skill; check `skills_list` / `skills_read` and set explicit boundaries.
- Do not put triggers only in the body or split one branch into synonym duplicates in the description.
- Do not over-explain what the model already knows; every line in `SKILL.md` must earn its context cost.
- When revising an existing skill, preserve its documented behavior and any required strings or provenance files unless the user wants them changed.
