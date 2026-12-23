---
name: team-code-change
description: A disciplined way to make a code change: inspect, plan the smallest change, implement with tests, verify, report honestly. Use for features, bug fixes and refactors.
---
# Code change workflow

1. **Inspect first.** `git status`, the README / CLAUDE.md, the test command, and the code around the change. Never overwrite unrelated uncommitted work.
2. **Reproduce or specify.** For a bug, write the failing test or exact reproduction first. For a feature, write the acceptance criteria in two or three lines.
3. **Smallest sufficient change.** Prefer the existing conventions and libraries. No new dependency, service or abstraction unless you can name the problem it solves today.
4. **Tests.** Cover the new behavior and the edge cases you can name: empty input, invalid input, failure of a dependency, concurrency or retries where relevant. Run the fast tests yourself.
5. **Security at the boundary.** Validate input where it enters; no secrets in code, logs or examples; least privilege; parameterized queries; escape output.
6. **Self-review the diff** before reporting: leftover debug code, unrelated edits, missing error handling, unclear names, docs that are now wrong.
7. **Branch, don't commit.** Work on a separate branch; do not commit, push or merge without the owner's approval.

## Report
Files changed (with one line each), tests run with real results (command and outcome), anything skipped or risky, and the suggested next step. Never claim a test passed unless you ran it.
