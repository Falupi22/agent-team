# Agent registry (shared across projects)

Owner-maintained. A team lead may edit only its own project row and only the "Now" column.

## Projects (priority 1 = highest)
| Priority | Project | Folder | Code path | Status | Now |
|---|---|---|---|---|---|
| 1 | <project-1> | | | | |
| 2 | <project-2> | | | | |
| 3 | <project-3> | | | | |
| 4 | <project-4> | | | | |
| 5 | <project-5> | | | | |

## Shared agents (live in ~/.claude/agents)
Single-writer agents: only one project at a time may have them editing code.
| Agent | Used by | Busy with (project / task) | Since |
|---|---|---|---|
| developer | | | |
| test-runner | | | |

Read-only / draft-only agents (legal-advisor, financial-advisor, lead-scout, marketing-advisor,
sales-advisor, *-reviewer, security-auditor, ...) can serve several projects in parallel.

## Conflict rule
If two projects need the same single-writer agent, the lower priority number goes first.
The other lead sets the task to `blocked (waiting for <agent>)` and tells the owner.
The owner may override priority at any time.

## Change log for agent definitions
Changing an agent in ~/.claude/agents affects ALL projects. Owner approves; log it here.
| Date | Agent | Change | Reason |
|---|---|---|---|