---
name: performance-alternatives
description: "Researches faster or lower-latency libraries, algorithms, and coding methods for a repository or hotspot while preserving security, visual fidelity, and functionality. Use when the user asks to find alternative libraries, optimize performance, reduce latency, speed up a hot path, or research faster coding methods. Outputs findings and a prioritized plan only; does not auto-edit code. Not for broad whole-repo audits or dependency-freshness reviews (use codebase-overview), and not for UI design or layout work (use antislop-ui)."
version: 1.0.0
---

# Performance Alternatives

Find evidence-backed ways to improve speed, latency, throughput, or resource usage without weakening security, changing visual output, or breaking behavior. Default to findings and a prioritized implementation plan; write code only after the user approves a specific candidate.

Scope boundary: use this skill for targeted or whole-app performance research with hard non-regression gates. Use `codebase-overview` for broad repository audits (dependency freshness, lint, general quality), and `antislop-ui` for UI design or layout changes.

## Workflow

1. **Pin the target and baseline**
   - Use the user's stated bottleneck, endpoint, page, or file when given; otherwise inspect the repo for likely hotspots (hot loops, request paths, queries, rendering, serialization, I/O, payload size).
   - Detect the stack, package manager, and existing benchmark, test, typecheck, security, and visual-check commands from `README`, `AGENTS.md`, CI config, and package/build files. Do not assume a toolchain.
   - Capture a baseline before proposing gains: existing benchmarks, profiler output, timing logs, bundle stats, or query plans. If no measurement exists, say so and mark estimates as low confidence.
   - Use available code intelligence for discovery (for example ARIVE `get_symbols_overview`, `rag_query`, `search_query`, `get_diagnostics`) and read the relevant files directly.

2. **Generate candidate alternatives**
   - Consider: replacement libraries, lighter or faster APIs, better data structures/algorithms, caching, batching, concurrency/async, query and index changes, payload reduction, lazy loading, build/runtime configuration, and native platform APIs.
   - For external libraries, verify current version, maintenance status, license, known CVEs/advisories, bundle/runtime characteristics, and migration path via web search and primary sources (official docs, registries, issue trackers, reproducible benchmarks).
   - Record every candidate with: current approach, proposed alternative, evidence source, expected impact, effort, and risks. Never invent versions, benchmarks, or compatibility claims.

3. **Apply the mandatory gates**
   - Read `references/evidence-gates.md` before scoring candidates.
   - Every candidate must pass **security**, **visual fidelity** (when UI-visible), and **functionality** gates.
   - Reject candidates that require weakening auth, validation, TLS, permissions, accessibility, hidden UI changes, or test suppression. If equivalence cannot be verified, reject it or escalate it as unproven instead of recommending it.

4. **Rank and produce the report**
   - Prioritize by expected gain, confidence, risk, and effort. Separate quick wins from larger changes, and include at least one low-risk option when possible.
   - For each recommended candidate, define the validation plan: benchmark method, success metric and threshold, and required checks.
   - Populate `assets/report-template.md` and return the same content in the response.

5. **Stop or iterate**
   - Stop when the target is met with verified evidence, or when remaining candidates fail the gates or lack support.
   - If the user explicitly approves implementation of a specific candidate, apply one candidate at a time, rerun the baseline benchmark plus all applicable gates, and revert anything that regresses security, visual fidelity, functionality, or the target metric. Return to step 2 when a candidate fails.

## Decision Rules

- **Security is non-negotiable**: no weaker authn/authz, input validation, isolation, TLS, secret handling, dependency provenance, or new unpatched CVEs.
- **Visual fidelity**: any UI-affecting change needs a visual comparison (existing visual tests, screenshots, or explicit before/after check); do not silently alter layout, styling, accessibility, or interaction.
- **Functionality**: preserve observable behavior and public contracts unless the user explicitly requests a behavior change; rely on repo tests, type checks, builds, and manual verification where needed.
- **Evidence over intuition**: lower confidence when measurements are missing; prefer reproducible benchmarks from the actual repo or a representative workload.
- **Findings first**: do not edit application code as part of the default workflow.

## Rules

- Do not duplicate `codebase-overview`'s broad audit or `antislop-ui`'s UI work; stay focused on performance and latency alternatives.
- Use the repository's own verification commands found in its docs/CI rather than hardcoding a toolchain.
- Keep claims traceable with `file:line`, command output, or source URLs.
- Do not fabricate line numbers, test results, package versions, or benchmark numbers.
