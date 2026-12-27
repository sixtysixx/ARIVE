# Codebase Overview Report

Generated: {{timestamp}}

## Summary

- Languages: {{languages}}
- Files analyzed: {{file_count}}
- Critical issues: {{critical_count}}
- Warnings: {{warning_count}}
- Suggestions: {{suggestion_count}}

## Dependency Analysis

### {{dependency_file}}

| Package | Current | Latest | Update Type | Notes |
| ------- | ------- | ------ | ----------- | ----- |
{{#each dependencies}}
| {{name}} | {{current_version}} | {{latest_version}} | {{update_type}} | {{notes}} |
{{/each}}

### Library Alternatives

#### {{package_name}}

- **Current**: {{current_name}}, version {{current_version}}
- **Alternative**: {{alternative_name}}, version {{alternative_version}}
- **Pros**: {{pros}}
- **Cons**: {{cons}}
- **Recommendation**: {{recommendation}}

## Performance Suggestions

{{#each performance_issues}}
- `{{file}}:{{line}}` - {{description}}
{{/each}}

## Code Quality Findings

| Severity | Confidence | File:Line | Issue | Suggested Fix |
| -------- | ---------- | --------- | ----- | ------------- |
{{#each findings}}
| {{severity}} | {{confidence}} | `{{file}}:{{line}}` | {{issue}} | {{fix}} |
{{/each}}

## Checks Run

- `{{command}}` → {{status}}
