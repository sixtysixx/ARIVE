# Reasoning Strategies

This directory contains short, named reasoning-strategy prompts as JSON. Each file has a `description` (what the strategy does) and a `prompt` (the text to inject or prepend to your request).

## Available Strategies

- `standard.json` - Standard prompting: answer directly without explanation
- `cot.json` - Chain-of-Thought: think step by step
- `cod.json` - Chain-of-Draft: minimal 5-word-per-step drafts
- `aot.json` - Atom-of-Thought: break the problem into atomic sub-problems
- `ltm.json` - Least-to-Most: solve easiest to hardest
- `tot.json` - Tree-of-Thought: multiple paths, pick the best
- `reflexion.json` - Answer, critique, refine
- `self-refine.json` - Draft, critique, refine
- `self-consistent.json` - Multiple reasoning paths, select the most consistent answer

## Usage

Use these to preface a task when you want the model to reason a specific way. Strategies are intentionally prompt-sized: they set an approach, not a task. Pair them with the actual task in the usual category folders.

---

_Add new strategies as `<name>.json` with `description` and `prompt` keys._
