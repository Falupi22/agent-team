# Security

Agent Team is a **local, single-user** tool. It binds to `127.0.0.1`, uses an access token and lets AI agents edit files you point it at. Treat it like a terminal.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting on this repository
(Security tab → "Report a vulnerability"), or contact the maintainer privately. Include steps to reproduce and the version.

## What is in scope

- Bypassing the token, `Host`/`Origin` checks or cookie settings.
- Path traversal through project or agent names, or making the app read or write outside the workspace and a project's code path.
- Getting an agent to run a command from the always-denied list (`git push`, `git commit`, deletes, `curl`, publish/deploy).
- API-based agents: a tool path that escapes `project/` or `code/` (including through symlinks), reading a secret-looking file, writing where it is not allowed, a deleting or command-running capability, or the provider API key appearing in a response, error, log or the chat database.
- Telegram: acting on a message from anyone other than the configured private chat, pairing a bot with someone who does not know the one-time code, or any API response that contains the bot token.
- "Add agent": writing outside `<claude home>/agents`, overwriting an existing file, deleting a file this app did not create, or injecting content into the page through an agent's name or description, or editing an agent or skill file outside the marked block, `skills:` list and `tools:` line.
- Leaking the token, the Telegram bot token or message history.
- Agent CLIs: getting the app to start a program or arguments other than the ones entered in the form, or getting chat text (including a team lead's or an agent's reply) onto a command line or into a shell.
- Team lead hand-offs: getting work handed to an agent that is not on the team, or past the round limit.

## Out of scope

- Anything that requires exposing the port to a network (not supported).
- Prompt injection that makes an agent misbehave **within** what it is allowed to do (edit files in its project). Review agent changes before you commit; the agents are told never to commit for you.
- Issues in Claude Code itself: report those to Anthropic.
- What an agent CLI (Codex CLI, Gemini CLI, Aider, ...) does with its own permissions: the app does not confine those programs, and says so in the form. Report issues in them to their makers.

## Hardening checklist for users

- Keep `.data/` (token, database, Telegram settings) out of git and cloud sync.
- Enable two-step verification on Telegram if you turn on task intake.
- Point each project's code path only at that project's folder.
