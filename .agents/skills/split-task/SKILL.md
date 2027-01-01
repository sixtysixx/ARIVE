---
name: split-task
description: "Breaks a broad task into ordered waves of parallel work and writes a to-do ledger. Use when the user asks to split, phase, chunk, or break down a task, plan a big change into phases or waves, or says a task is too big to start. Always grills the user first with frontier-round questions, then writes plan.md and todo.md under .arive/plans/<slug>/. Plan-only: it does not execute the work — hand off to executing-plans. Not for small, fully specified changes that need no decomposition."
version: 1.0.0
---

# Split Task

Turn a broad task into a wave plan the user can execute. A **wave** is a batch
of tasks that can run in parallel; waves run in order because later waves
depend on earlier ones. The output is two files: `plan.md` (the decomposition)
and `todo.md` (the live checklist the user and executor update as work lands).

This skill plans only. It does not implement. When the plan is approved, hand
off to `executing-plans`.

## Phase 1: Grill (always)

Never split a task you have not grilled. The grill is the frontier-round
interview below, adapted from the `grill-me` skill.
It runs on every invocation, broad or narrow — a narrow task just
has a short frontier.

Map the task as a **design tree**: every decision branches into the decisions
that hang off it. Work the tree in **rounds**. The **frontier** is every
decision whose prerequisites are already settled: the questions you can ask
_now_ without guessing at answers you have not heard yet. Ask the whole
frontier in one round, numbered, each with your recommended answer. Then wait
for the user's answers before the next round.

Format a round like so:

```
❓ **Q1** - **<question title>**: <question body, may include multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body>

➡️ <your recommended answer>
```

Word each question so "yes" accepts your recommended answer. A question whose
answer depends on another question still open in this round belongs to a
_later_ round, not this one.

Finding **facts** is your job, never the user's. When a frontier question needs
a fact from the environment (files, code, docs, git history), look it up with
your tools or a subagent; do not ask the user for anything you could find
yourself. The **decisions** are the user's: put each to them and wait.

Grill until the frontier is empty: every branch visited, every fact looked up,
nothing left silently assumed. Do not write the plan until the user confirms
you have reached a shared understanding.

Questions worth asking when they are on the frontier:

- What does "done" look like — the acceptance criteria and the check that proves it?
- What is explicitly out of scope?
- What are the hard constraints (files, APIs, deadlines, things not to touch)?
- Which parts are independent, and which must land before others?
- How big should a wave be — one reviewable change per wave, or as few waves as possible?

## Phase 2: Decompose into waves

With the shared understanding settled:

1. **List the work units.** Each unit is one concrete, verifiable change
   (a file, a function, a doc section, a config). Name the file or symbol it
   touches so the executor can find it.
2. **Order by dependency.** A unit that consumes what another produces goes in
   a later wave. Units with no dependency between them share a wave.
3. **Size the waves.** A wave should be small enough to review in one pass and
   large enough to be worth a checkpoint. If a wave has one task, say why it
   cannot be parallelised.
4. **Name the check for each wave.** Every wave ends with a verification the
   executor can run (a test command, a build, a manual check). If you cannot
   name one, the wave is not ready.
5. **Flag open questions.** Anything the grill did not settle goes in the
   `Needs refining` section of the todo file, not silently into the plan.

## Phase 3: Write the files

Write both files to `<repo-root>/.arive/plans/<task-slug>/` (git-ignored
scratch, same convention as `executing-plans`). `<task-slug>` is a short
kebab-case name for the task.

`plan.md` — the decomposition:

```markdown
# <Task title>

## Goal
<one paragraph: what done looks like>

## Out of scope
- <...>

## Waves

### Wave 1 — <name>
- **Task 1.1** — <what changes, which file/symbol>
- **Task 1.2** — <...>
- **Check:** <command or manual check>

### Wave 2 — <name>
...
```

`todo.md` — the live ledger. Use this exact shape:

```markdown
# Todo — <task title>

Plan: plan.md

## Wave 1 — <name>
- [ ] Task 1.1 — <what changes>
- [ ] Task 1.2 — <what changes>
- [ ] Check: <command>

## Wave 2 — <name>
- [ ] Task 2.1 — <what changes>
- [ ] Check: <command>

## Needs refining
- <open question or assumption the grill did not settle>
```

Status legend: `- [ ]` not started, `- [x]` done. The executor marks items as
they land; the `Needs refining` section is where unresolved questions live
until they are answered or dropped.

## Phase 4: Hand off

Show the user the wave summary (wave names, task counts, checks) and the file
paths. Ask for approval. On approval, point them at `executing-plans` to run
the plan — do not start implementing here.

## Rules

- Grill before splitting, every time. A split without a grill is a guess.
- Facts are yours to find; decisions are the user's to make.
- Waves are parallel batches; order them by dependency, never by convenience.
- Every wave has a check. No check, no wave.
- Unsettled questions go in `Needs refining`, never silently into the plan.
- Plan only. Do not edit code or run the plan's checks.
