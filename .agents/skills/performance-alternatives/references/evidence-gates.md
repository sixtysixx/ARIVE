# Evidence and Non-Regression Gates

Use this checklist for every candidate before recommending it.

## Table of Contents

- Gate 1: Security
- Gate 2: Visual Fidelity
- Gate 3: Functionality
- Evidence Confidence
- Ranking Rubric
- Common Rejections

## Gate 1: Security

Reject or escalate any candidate that:

- Weakens authentication, authorization, session handling, CSRF protection, or rate limiting.
- Removes or bypasses input validation, sanitization, output encoding, or sandboxing.
- Downgrades TLS, crypto algorithms, key sizes, secret storage, or dependency provenance.
- Adds a new dependency with known unpatched CVEs, unclear maintenance, or incompatible licensing.
- Broadens network exposure, disables security headers, or reduces logging/audit guarantees needed for detection.
- Requires disabling security tests, scanners, or policy checks.

Verification: cite advisory/CVE lookup, dependency audit output, security tests, or a reviewed diff that preserves the same trust boundaries.

## Gate 2: Visual Fidelity

Apply whenever rendering, styling, layout, assets, fonts, animation, or interaction changes.

Require one of:

- Existing visual regression tests or screenshot comparisons pass.
- Before/after screenshots at relevant viewports show no unintended visual difference.
- Explicit user approval for an intended visual change.

Check layout, spacing, typography, color, responsive breakpoints, loading states, accessibility affordances, and interaction feedback. A faster page that changes what the user sees does not pass.

## Gate 3: Functionality

Require the repo's applicable checks for the touched area, discovered from docs/CI:

- Tests (unit, integration, end-to-end).
- Type checking, linting, build/compile.
- Manual behavior check for paths without automated coverage.

Preserve public APIs, error behavior, edge cases, data formats, accessibility, and feature parity unless the user explicitly requested a behavior change.

## Evidence Confidence

| Confidence | Evidence                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------- |
| High       | Measured baseline and post-change result on the actual repo/workload, plus all gates passing. |
| Medium     | Measured proxy/benchmark or strong primary-source benchmark, with a concrete validation plan. |
| Low        | Estimated from docs or comparable systems; no local measurement yet.                          |
| Unproven   | Gate cannot be verified; do not recommend without explicit escalation.                        |

## Ranking Rubric

Rank candidates by:

1. Gate status: only verified or clearly verified-as-planned candidates.
2. Expected impact on the user's target metric.
3. Confidence of evidence.
4. Security, visual, and behavioral risk.
5. Integration effort and reversibility.

Prefer quick wins with high confidence and low risk; label larger bets clearly with their validation requirements.

## Common Rejections

- "Drop this validation for speed" → reject.
- "Hide or restyle the UI to reduce render cost" → reject unless explicitly requested and visually verified.
- "Silence failing tests or skip checks" → reject.
- "Use an unmaintained fork with a CVE" → reject.
- "No benchmark, but it should be faster" → mark low confidence and provide a measurement plan.
