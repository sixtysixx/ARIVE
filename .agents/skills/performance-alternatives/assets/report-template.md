# Performance Alternatives Report

Generated: {{timestamp}}

## Target and Baseline

- Target: {{target}}
- Stack and commands discovered: {{stack_and_commands}}
- Baseline measurement: {{baseline}}
- Constraints: preserve security, visual fidelity, and functionality

## Summary

- Candidates evaluated: {{evaluated_count}}
- Recommended: {{recommended_count}}
- Rejected or escalated: {{rejected_count}}
- Top recommendation: {{top_recommendation}}

## Candidates

| Rank | Candidate | Change | Expected Gain | Effort | Confidence | Security | Visual | Functionality | Verdict |
| ---- | --------- | ------ | ------------- | ------ | ---------- | -------- | ------ | ------------- | ------- |
{{#each candidates}}
| {{rank}} | {{name}} | {{change}} | {{expected_gain}} | {{effort}} | {{confidence}} | {{security_status}} | {{visual_status}} | {{functionality_status}} | {{verdict}} |
{{/each}}

## Details

### {{candidate_name}}

- **Current**: {{current_approach}}
- **Proposed**: {{proposed_alternative}}
- **Evidence**: {{evidence_sources}}
- **Risks**: {{risks}}
- **Validation plan**: {{validation_plan}}
- **Files likely affected**: {{affected_files}}

## Rejected or Escalated

- `{{candidate_or_item}}` — {{reason}} (gate: {{gate}})

## Checks and Sources

- Commands run: {{commands_run}}
- Sources verified: {{sources}}
- Open questions: {{open_questions}}
