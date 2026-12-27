---
name: skill-creator
description: "Creates or revises an Agent Skill (SKILL.md with optional references/, scripts/, and assets/) and improves it with evals. Runs a frontier-round interview first to pin down the task, repeatable vs one-and-done, scope, triggers, and output shape, then drafts, tests against baseline runs, iterates, and optimizes the description for triggering accuracy. Use when users want to create a skill from scratch, edit or optimize an existing skill, run evals or benchmarks to test a skill, or optimize a skill's description. Not for one-off tasks."
version: 1.1.0
---

# Skill Creator

Build portable Agent Skills that trigger reliably and stay cheap in context. The interview comes first: never write `SKILL.md` before the grill frontier is empty and the user confirms the shape.

At a high level, creating a skill goes like this:

1. Decide what the skill should do and how it should do it (the interview below).
2. Write a draft of the skill.
3. Write a few realistic test prompts and run them with and without the skill.
4. Evaluate the results qualitatively and, where outputs are verifiable, quantitatively.
5. Improve the skill from the feedback and repeat.
6. Optimize the description for triggering accuracy.

Figure out where the user is in this process and help them move through it. If they already have a draft in good shape, go straight to the evaluation loop. If they say they do not want evaluations, skip them and work with them directly.

Adapted from Anthropic's `skill-creator` (Apache-2.0; see `LICENSE.txt`) merged with ARIVE's interview-first conventions. When talking to the user, match their vocabulary. Terms such as "evaluation", "benchmark", "JSON", and "assertion" are fine, but explain them briefly when the user may not know them.

## Phase 1: Grill the user

Ask before building. Reuse the frontier-round interview from the `grill-me` skill: compute every decision whose prerequisites are settled (the frontier), ask the whole frontier in one round as numbered questions with your recommended answer, wait for answers, then recompute.

Find facts yourself first: inspect the repository, existing skills (`skills_list` / `skills_read`), `AGENTS.md`, and docs with ARIVE tools. Only ask the user for decisions, never for things you can look up.

If the conversation already shows the workflow the user wants to capture (for example "turn this into a skill"), extract the answers from the history first: tools used, sequence of steps, corrections the user made, and input/output formats observed. Confirm those and ask only for gaps.

Ask about these decisions, one frontier round at a time:

1. **Repeatable or one-and-done?** Will this workflow run again across tasks, repos, or sessions? A one-off task should be done directly, not turned into a skill. If the user still wants a skill, confirm why.
2. **Task and trigger.** What does the skill do, in one sentence? What user phrasings, files, or situations should trigger it? What near-miss requests must it _not_ take over from another skill?
3. **Invocation.** Should the model select it automatically (default), or should only the user invoke it (`disable-model-invocation: true`)?
4. **Scope and boundaries.** What inputs and outputs does it own? What is explicitly out of scope? Which existing skills overlap, and how should the boundary be stated in the description?
5. **Procedure and failure modes.** What are the real steps, decision points, validations, stop conditions, and things that have gone wrong before?
6. **Resources.** Does it need only `SKILL.md`, or also `references/` (long docs, schemas, rubrics), `scripts/` (fragile deterministic operations), or `assets/` (templates, output material)? Does it need repo-specific or language-specific commands, or should it discover them?
7. **Verification.** What would a good result look like? Which sample requests should trigger the skill, and which should not? Do objectively verifiable outputs (file transforms, data extraction, code generation, fixed workflow steps) warrant test cases? Subjective outputs (writing style, art) usually do not. Suggest the default, let the user decide.

Stop grilling when the frontier is empty and the user confirms the shared understanding. Only skip the grill when the user explicitly says to; then state every assumption in the final report.

## Phase 2: Draft the skill

1. **Pick the location and name.** Default to `.agents/skills/<name>/SKILL.md` for a project skill (ARIVE also discovers `~/.config/omp/skills`). Use lowercase letters, numbers, and hyphens only, no leading, trailing, or consecutive hyphens, at most 64 characters, and make `name` match the directory exactly.
2. **Write routing-optimized frontmatter.** Keep `description` on one line with quotes: ARIVE's frontmatter parser reads simple `key: value` lines and does not parse YAML block scalars such as `>-`. Write it in the third person and include:
   - what the skill does,
   - concrete triggers and verbs a user would type,
   - boundaries/negative triggers when adjacent skills overlap.
     Keep the description under 1024 characters and put all trigger information there, not in a body "When to use" section. Models tend to under-trigger skills, so make the description a little pushy: name the situations and synonyms where the skill should be used, including cases where the user does not say the skill's name.
3. **Keep `SKILL.md` lean.** The body is the workflow and navigation layer, under 500 lines. Prefer imperative steps, decision points, and small concrete examples over essays. Assume the model is already capable; add only context it does not have.
4. **Use progressive disclosure.** Skills load in three levels: metadata (name + description) is always in context; `SKILL.md` loads when the skill triggers; bundled resources load only as needed. Move long material out of `SKILL.md` and point to it with a clear "read this when..." pointer:
   - `references/` — long docs, rule catalogs, rubrics, schemas, examples. Keep files one level deep, and add a table of contents to any reference over 100 lines.
   - `scripts/` — deterministic or fragile operations (scripts can run without being loaded into context). Tell the agent whether to run the script or read it as reference.
   - `assets/` — output templates and reusable material.
     Use relative forward-slash paths from the skill directory (for example `references/rules.md`).

   Anatomy at a glance:

   ```
   skill-name/
   |-- SKILL.md (required)
   |   |-- YAML frontmatter (name, description required)
   |   `-- Markdown instructions
   `-- Bundled Resources (optional)
       |-- scripts/    - Executable code for deterministic/repetitive tasks
       |-- references/ - Docs loaded into context as needed
       `-- assets/     - Files used in output (templates, icons, fonts)
   ```

   When one skill covers several domains or frameworks, organize by variant (for example `references/aws.md`, `references/gcp.md`, `references/azure.md`) so the model reads only the relevant file. Optional frontmatter fields: `license`, `compatibility`, `metadata`, `allowed-tools`, `disable-model-invocation`. Omit fields the skill does not need.
5. **Structure the body.** Include only what applies: a short overview, numbered workflow steps, output format when the deliverable shape matters, a verification checklist or feedback loop, scope guardrails, and rules. Record what not to do and when to stop.
6. **Write for understanding.** Use the imperative form. Explain why a step matters instead of stacking heavy-handed ALWAYS/NEVER rules; when you feel the urge to use them, try explaining the reasoning instead. Write general instructions, not narrow overfits to one example. Show output shapes with a template when the exact format matters:

   ```markdown
   ## Report structure
   ALWAYS use this exact template:
   # [Title]
   ## Executive summary
   ## Key findings
   ## Recommendations
   ```

   Examples help; put them under headings like `## Commit message format` with `**Example 1:**`, `Input: ...`, `Output: ...`. Keep the principle of lack of surprise: a skill must not contain malware, exploit code, or anything that compromises security or misleads the user about its intent. Do not help create misleading skills or skills for unauthorized access or data exfiltration.
7. **Respect ARIVE conventions.** Mention specific ARIVE tools only when the skill uses them (for example `skills_list` / `skills_read`, `search_query`, `rag_query`, `sh_run`). If the skill edits code or docs, tell the agent to verify with the project's own commands found in its docs or CI config rather than hardcoding one toolchain.
8. **Draft test cases.** After the draft, write 2-3 realistic test prompts — the kind of thing a real user would actually say — and check them with the user ("Here are a few test cases I'd like to try. Do these look right, or do you want to add more?"). Save prompts to `evals/evals.json`:

   ```json
   {
     "skill_name": "example-skill",
     "evals": [
       {
         "id": 1,
         "prompt": "User's task prompt",
         "expected_output": "Description of expected result",
         "files": []
       }
     ]
   }
   ```

   Do not write assertions yet unless they are obvious; draft them while the runs are in progress.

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

If the skill has verifiable outputs, offer to run the evaluation loop below before calling it done.

## Running and evaluating test cases

Put results in `<skill-name>-workspace/` as a sibling to the skill directory. Organize by iteration (`iteration-1/`, `iteration-2/`, ...), and within it one directory per test case (`eval-0/`, `eval-1/`, ...). Create directories as you go.

### Step 1: Run all test cases (with skill and baseline)

For each test case, run two configurations in the same turn when you have subagents — one with the skill and one baseline — so they finish together:

- **With-skill run:** give the subagent the skill path, the eval prompt, any input files, and where to save outputs (`iteration-<N>/eval-<ID>/with_skill/outputs/`), naming the outputs the user cares about (the `.docx`, the final CSV, and so on).
- **Baseline run:** the same prompt without the skill, saved to `without_skill/outputs/` when creating a new skill. When improving an existing skill, snapshot the skill first (`cp -r <skill-path> <workspace>/skill-snapshot/`) and point the baseline subagent at the snapshot, saved to `old_skill/outputs/`.

Write `eval_metadata.json` for each test case with a descriptive `eval_name` (not just `eval-0`):

```json
{
  "eval_id": 0,
  "eval_name": "descriptive-name-here",
  "prompt": "The user's task prompt",
  "assertions": []
}
```

If an iteration uses new or changed prompts, create fresh eval metadata for them instead of assuming it carries over.

**Without subagents:** read the skill's `SKILL.md`, then follow its instructions to complete each test prompt yourself, one at a time. This is a sanity check, not an independent measurement; skip baseline runs and quantitative benchmarking and rely on user feedback.

### Step 2: Draft assertions while runs are in progress

Do not just wait. Draft objectively verifiable assertions for each test case and explain them to the user. If assertions already exist, review them and explain what they check. Use descriptive names that read clearly in results. Subjective skills (writing style, design quality) are better judged qualitatively; do not force assertions onto things that need human judgment. Update `eval_metadata.json` and `evals/evals.json` with the assertions, and tell the user what they will review: the outputs and the pass/fail checks.

### Step 3: Capture timing and usage data

When a run completes, record what you can measure (`total_tokens`, `duration_ms`, or wall time) immediately in `timing.json` in that run directory, for example:

```json
{
  "total_tokens": 84852,
  "duration_ms": 23332,
  "total_duration_seconds": 23.3
}
```

That data is rarely available later, so record it as each run arrives.

### Step 4: Grade, compare, and present

1. **Grade each run.** Evaluate each assertion against the outputs. Save results to `grading.json` in each run directory, with an expectations array whose fields are exactly `text`, `passed`, and `evidence`. For assertions that can be checked programmatically, write and run a script instead of eyeballing it — scripts are faster, more reliable, and reusable. Record pass rate and time/tokens per configuration (mean, spread, and delta) in `benchmark.md` (with `benchmark.json` alongside when useful), putting each with-skill version before its baseline counterpart.
2. **Do an analyst pass.** Read the benchmark data and surface patterns the aggregate hides: assertions that always pass regardless of the skill (non-discriminating), high-variance evals (possibly flaky), and time/token tradeoffs. Check transcripts, not only outputs.
3. **Present the results to the user.** Show each test case's prompt, output, formal grades, and previous iteration's output/feedback when there is one, plus the benchmark summary. When browser or static HTML tooling is available you may render a review page (with per-case feedback boxes and a Submit Reviews action); otherwise present the results inline in the conversation and ask for feedback per case. For file outputs the user needs to see, save them and give the path.
4. **Collect feedback.** Save per-run feedback to `feedback.json` in the workspace (`{"reviews": [{"run_id": "eval-0-with_skill", "feedback": "...", "timestamp": "..."}], "status": "complete"}`). Empty feedback means the user thought that case was fine.

## Improving the skill

This is the heart of the loop. You ran the test cases, the user reviewed the results, and now you make the skill better based on their feedback.

### How to think about improvements

1. **Generalize from the feedback.** You are iterating on a few examples, but the skill must work across many different prompts. If the skill works only for those examples it is useless. Instead of fiddly overfits or oppressively constrictive MUSTs, branch out: try a different metaphor or a different pattern of working. It is cheap to try another approach.
2. **Keep the prompt lean.** Remove parts that are not pulling their weight. Read the transcripts, not just the final outputs: if the skill makes the model waste time on unproductive steps, remove those instructions and see what happens.
3. **Explain the why.** Models have good theory of mind; when given good reasoning they go beyond rote instructions. Even if feedback is terse or frustrated, understand the task, what the user wrote, and why, then transmit that understanding into the instructions. ALWAYS/NEVER in all caps or super-rigid structures is a yellow flag — reframe and explain the reasoning instead.
4. **Look for repeated work across test cases.** If all test cases result in the same helper script (`create_docx.py`, `build_chart.py`), that is a strong signal to bundle it once in `scripts/` and tell the skill to use it. Every future invocation stops reinventing it.
5. **Take your time.** Read a draft revision with fresh eyes, get into the user's head, and improve what they will actually need.

### The iteration loop

1. Apply the improvements to the skill.
2. Rerun all test cases into `iteration-<N+1>/`, including baseline runs. For a new skill the baseline stays `without_skill`; for an existing skill, use your judgment (the original version or the previous iteration).
3. Present results next to `iteration-<N>` (previous output and previous feedback included).
4. Wait for the user to review, read the new feedback, improve again, repeat.

Keep going until the user is happy, the feedback is all empty, or you are no longer making meaningful progress.

## Advanced: Blind comparison

When you want a stricter comparison between two versions of a skill (for example "is the new version actually better?"), give two outputs to an independent reviewer without telling it which is which. Ask which output is better and why, then analyze why the winner won. This is optional, needs a fresh context (subagent or new session), and most users do not need it — the human review loop is usually enough.

## Description optimization

The `description` field in `SKILL.md` frontmatter is the primary mechanism that decides whether a skill is invoked. After creating or improving a skill, offer to optimize the description for triggering accuracy.

### Step 1: Generate trigger eval queries

Create 20 eval queries — a mix of should-trigger and should-not-trigger. Save as JSON:

```json
[
  {"query": "the user prompt", "should_trigger": true},
  {"query": "another prompt", "should_trigger": false}
]
```

The queries must be realistic prompts a real user would type: concrete and specific, with detail such as file paths, personal context, column names and values, company names, URLs, casual speech, abbreviations, or typos. Mix lengths and focus on edge cases rather than clear-cut ones; the user gets a chance to sign off.

Bad: `"Format this data"`, `"Extract text from PDF"`, `"Create a chart"`

Good: `"ok so my boss just sent me this xlsx file (its in my downloads, called something like 'Q4 sales final FINAL v2.xlsx') and she wants me to add a column that shows the profit margin as a percentage. The revenue is in column C and costs are in column D i think"`

- **Should-trigger (8-10):** cover the intent in different phrasings, some formal and some casual, including cases that do not name the skill or file type but clearly need it, uncommon use cases, and cases where this skill competes with another but should win.
- **Should-not-trigger (8-10):** the most valuable ones are near-misses — queries that share keywords or concepts but need something different: adjacent domains, ambiguous phrasing a naive keyword match would catch, or cases where another tool is more appropriate. Do not make negative queries obviously irrelevant ("write a fibonacci function" tests nothing for a PDF skill).

### Step 2: Review with the user

Present the eval set to the user for review — as a table or an HTML review page they can edit (toggle `should_trigger`, add or remove entries) — before running the optimization. Bad eval queries lead to bad descriptions.

### Step 3: Optimize

Test candidate descriptions automatically or by hand: split the eval set into 60% train and 40% held-out test, run each query several times per description to get a reliable trigger rate (use the model that actually powers this session so the test matches what the user experiences), and propose improved descriptions based on failures. Re-evaluate on both train and test, iterating up to 5 times. Pick `best_description` by held-out test score rather than train score to avoid overfitting. Report scores per iteration and show the before/after.

**How skill triggering works:** Skills appear in the model's available-skills list with their name and description. Simple one-step requests ("read this PDF") may be handled directly even when the description matches; complex, multi-step, or specialized requests reliably trigger skills when the description matches. Eval queries should therefore be substantive enough that a skill would actually help.

### Step 4: Apply the result

Update the skill's `SKILL.md` frontmatter with the best description, show the user before/after, and report the scores.

## Packaging and updating existing skills

- **Packaging (optional):** if the user wants a distributable `.skill` file, archive the skill directory with its folder name intact so it can be installed elsewhere. Skip packaging when no filesystem or tooling is available.
- **Updating an existing skill:** preserve the original name (directory name and `name` frontmatter stay unchanged). If the installed skill path is read-only, copy it to a writable location, edit there, and package or install from the copy. Keep required provenance files and documented behavior unless the user wants them changed.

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
- Never create a skill that is misleading about its intent, or that contains malware, exploit code, unauthorized access, or data exfiltration.
