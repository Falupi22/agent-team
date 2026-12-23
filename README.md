# Agent Team

A local web app for working with a **team of Claude Code agents**, one project at a time.
You chat in plain language; a team lead per project hands the work to specialist agents
(developer, test runner, legal, finance, leads, marketing, sales), keeps a task board and a daily log,
and reports back.

It runs on your computer, uses your own `claude` login, and needs **no API key** and **no `npm install`**.

> **Status: early (0.1).** Built and tested on Windows. macOS/Linux code paths exist but are untested.
> The UI comes in **English** (default) and **Hebrew** (right-to-left); switch with the language button at the top of the sidebar.
> The agents reply in whatever language you write. More languages: add a block to [`app/i18n.mjs`](app/i18n.mjs).

## What you get

- **Agents on other models.** An agent can run on OpenAI (GPT), Google Gemini, or a local model (Ollama, LM Studio, llama.cpp), next to the Claude ones in the same team and room. See [Using other models](#using-other-models-gpt-gemini-local).
- **Your own agents.** Add an agent from the UI (id, description, instructions, permission level) or register one you already have; it joins the team room, `@mentions` and Telegram like the built-in ones.
- **Default agents with default skills.** Seven ready agents and eight small skills ship in the box (see below).
- **One workspace, many projects.** Each project has its own team-lead chat, board (`BOARD.md`), status (`STATUS.md`) and daily log, plus the path to its code.
- **Chat with any agent directly, or with the whole team in a room** (`@developer`, `@legal-advisor`, ...). Tagged agents answer in parallel.
- **Unread badges** per chat, browser notification and sound when an agent finishes in a chat you are not looking at.
- **Tokens and an estimated cost under every reply**, plus a warning (and automatic fresh start) when a chat gets long and expensive.
- **A local database** (SQLite) with every message, with timestamps.
- **Dark and light themes**, an "Add project" dialog, a restart button that refuses to interrupt running agents.
- **Optional Telegram bot, connected from the UI:** a notification when an agent finishes and, if you enable it, tasks sent from your own private chat.

## Requirements

- [Node.js](https://nodejs.org) **22 or newer** (the message database uses the built-in `node:sqlite`, which Node still marks experimental).
- [Claude Code](https://code.claude.com) installed and logged in (`claude` works in a terminal).
- Claude Code is needed for the team lead and the Claude agents; agents on other models only need their provider (a key, or a local server).
- Git is recommended: the agents are told to work on branches and never to commit or push for you.

## Quick start

```bash
git clone <this repository> agent-team
cd agent-team
node scripts/setup.mjs --dry-run   # shows what setup would do; changes nothing
node scripts/setup.mjs             # creates your workspace and installs the agents
npm start                          # prints a URL with an access token; open it once
```

Then click **＋ Add project** (name, and the folder with the project's code), pick the team lead, and write a task.
The same from the command line: `node scripts/new-project.mjs my-app /absolute/path/to/code`.

What `setup` does (it never overwrites or deletes anything):

1. Creates the workspace folder, `~/agent-team-workspace` by default (`--workspace DIR` to change).
2. Puts a `REGISTRY.md` in it (a shared list of projects and which single-writer agent is busy where).
3. Copies the agents from [`agents/`](agents) into `~/.claude/agents` and the default skills from [`skills/`](skills) into `~/.claude/skills`. If you already have one with the same name and different content, yours is kept and listed; `--force-agents` replaces it.

## First-run tutorial

The first time you open the app with no projects, a short tutorial opens by itself. Reopen it any time with the **?** button at the top of the sidebar. It walks through six steps: what the app does, a live check of your setup (Node.js, Claude Code installed, logged in, default agents and skills present, with a button that installs the missing defaults without overwriting anything), adding the first project, talking to the team, optional extras (Telegram, your own agents and skills), and safety, cost and where your data lives. Only yes/no facts are shown about your Claude login; your email and organization are never read by the page.

## Layout

```
agent-team/                 this repository: code only
  app/                      web server, UI, database, Telegram
  agents/                   the seven agent definitions installed by setup
  skills/                   the default skills installed by setup (SKILL.md each)
  templates/project/        copied for every new project
  scripts/                  setup.mjs, new-project.mjs
~/agent-team-workspace/     YOUR data (outside the repository)
  REGISTRY.md
  team.json                 the agents you added in the UI
  my-app/                   one folder per project: CLAUDE.md, CONTEXT.md, BOARD.md, STATUS.md, DAILY/
  .data/                    access token, messages.db, Telegram settings: private, never commit
```

## The agents

| Agent | Does | Limits |
|---|---|---|
| `developer` | Implements, fixes, refactors, with tests | Never commits, pushes, deploys or deletes without your approval |
| `test-runner` | Long test suites, reports real results | Does not change product code; local/staging only |
| `legal-advisor` | Contract/ToS/privacy/licensing review | Information, not legal advice; read-only |
| `financial-advisor` | Pricing, unit economics, cash flow | Not licensed advice; no investment picks |
| `lead-scout` | Finds and ranks potential customers from public sources | Never contacts anyone |
| `marketing-advisor` | Positioning, content and campaign plans | Drafts only; never publishes or spends |
| `sales-advisor` | Lead qualification, outreach drafts, call prep | Drafts only; never sends |

### Default skills

Each agent has a small skill that carries its working method, so the agents are useful out of the box and do not depend on skills you may not have:

| Skill | Used by |
|---|---|
| `team-task-handoff` | team lead: how to brief an agent |
| `team-code-change` | `developer` |
| `team-test-planning` | `test-runner` |
| `team-contract-review` | `legal-advisor` |
| `team-pricing-unit-economics` | `financial-advisor` |
| `team-icp-lead-scoring` | `lead-scout` |
| `team-positioning-messaging` | `marketing-advisor` |
| `team-outreach-drafting` | `sales-advisor` |

### Adding your own agent

Click **＋ Add agent** next to the agent buttons. You give it an id, a name, what it is for, its instructions, and a permission level:

- **Read-only:** reads files and searches the web.
- **Drafts:** also writes files and uses skills.
- **Full:** can edit code. The app's own rules (below) still apply to every agent.

The app writes `~/.claude/agents/<id>.md` (never overwriting an existing file) and lists the agent in `<workspace>/team.json`. If you already have an agent with that id, leave the instructions empty to add it to the team as it is. "Remove from team" deletes the definition file only if this app created it. Every agent the app creates ends with the same team rules: no commit, push, deploy, publishing, spending, deleting or contacting anyone without your approval.

### Skills

Click **Skills** next to an agent's name (under the agent buttons):

- **Attach your skills to the agent.** Tick the skills you want and save. The app does two things, because Claude Code runs an agent in two ways (checked with real runs): it adds a `skills:` list to the agent file, which preloads the full skill text when the team lead delegates a task to that agent, and a short marked block at the top of the agent's instructions, which makes the agent load the skills with the Skill tool in a direct chat or the team room. If the agent has a `tools:` list without `Skill`, the app adds it (and takes it out again when you detach everything).
- **Create a skill** (id, when to use it, instructions). It is written to `~/.claude/skills/<id>/SKILL.md`, never over an existing skill. Delete works only for skills this app created.
- **Plugin skills** (Legal, Finance, ...) are listed for information. They are not attached by name; an agent with the `Skill` tool can use them on its own.

Safety: the app changes an agent file only inside the marked block, the `skills:` list and (if needed) the `tools:` line. It keeps one backup of the file as you had it (`<agent>.md.agent-team.bak`, ignored by Claude Code), and detaching everything restores the original text exactly. Attached skills cost tokens on every run, so keep them short.

Optional: Anthropic's Legal, Finance, Sales and Marketing plugins add skills these agents use when present.
They are not included here; install them yourself with `/plugin` in Claude Code **at user scope**
(project-scope installs are invisible to the agents).

## Using other models (GPT, Gemini, local)

Claude agents run through Claude Code, as before. In **＋ Add agent**, the **Model** list also offers:

| Choice | Server | API key |
|---|---|---|
| OpenAI (GPT) | `https://api.openai.com/v1` | environment variable `OPENAI_API_KEY` |
| Google Gemini | Gemini's OpenAI-compatible endpoint | environment variable `GEMINI_API_KEY` |
| Local model | Ollama `http://localhost:11434/v1` (change the address for LM Studio, llama.cpp, ...) | none |
| Other OpenAI-compatible server | any address you enter (OpenRouter, a gateway, your own server) | a variable name you choose |

Fill in the model name (the **Test connection** button lists what the server offers), the instructions, and an access level: **read-only** (reads and searches files in the project) or **edit** (can also create and change files). The agent then shows up in the team room, with `@mentions`, unread badges, Telegram and the tutorial like any other.

How it works and what to know:

- **Keys are never stored.** The agent names an environment variable (for example `OPENAI_API_KEY`); set it before starting the app. The app never writes, shows or logs the key, and refuses to send one over plain `http` except to this computer or your local network.
- **Tools, not a shell.** These agents get a small built-in set: list, read, search and (with edit access) write or replace text in files, only inside the project's command-center folder (`project/`) and code folder (`code/`). They never see real paths, cannot delete, cannot run commands or tests, have no internet, and cannot read files that look like secrets (`.env`, keys, `.git`). Claude Code's skills and subagents do not apply to them.
- **Privacy.** With a cloud model, your messages and the files the agent reads go to that provider. A local model keeps everything on your machine. The form says which one applies.
- **Cost.** The app shows tokens for these agents but no price estimate.
- **Local models** are often slow on a CPU (the first message loads the model), may not support tools (the agent then continues as a plain chat and says so), and Ollama's default context window is small; raise it (for example `OLLAMA_CONTEXT_LENGTH=16384`) if an agent forgets its instructions.
- **The team lead is still Claude.** It can delegate to Claude agents only. Use the other agents directly or tag them in the team room.
- Not yet: running Gemini CLI / Codex CLI as full coding agents (with their own shell tools), and letting the Claude team lead delegate to non-Claude agents.

Tested with automated tests against a fake OpenAI-compatible server and by hand against a local Ollama (a small model without tool support, and one with tools). Not yet tested against the real OpenAI or Gemini services.

## Connecting Telegram

Click the **Telegram** chip at the bottom of the sidebar:

1. In Telegram, talk to `@BotFather`, send `/newbot`, and copy the token you get.
2. Paste the token in the dialog and press **Connect**. The app checks it with Telegram.
3. The app shows a one-time code. Send `/pair <code>` to your bot (or open the `t.me` link and press Start). Only that message from a private chat proves it is you, so a stranger who finds your bot cannot take it over.
4. Choose when to be notified, whether to include a short summary, and (off by default) whether you may give tasks to your agents from that chat. **Disconnect** deletes the token from this computer.

The token is stored only in `<workspace>/.data/telegram.json` and is never shown again or sent to the browser. If you prefer the terminal, `npm run telegram-setup` still works, and the env vars `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` override the file (then the dialog is read-only). A bot with a webhook set cannot be connected (the app reads messages by polling).

## Configuration

Environment variables (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4317` | Local port (always bound to `127.0.0.1`) |
| `AGENT_TEAM_ROOT` | `~/agent-team-workspace` | Workspace folder |
| `AGENT_APP_DATA` | `<workspace>/.data` | Token, database, Telegram settings |
| `AGENT_TEMPLATE_DIR` | `templates/project` | Template for new projects |
| `CLAUDE_HOME` | `~/.claude` | Where `setup` and "Add agent" write agents and skills; also passed to `claude` as its config folder |
| `AGENT_TEAM_LANG` | `en` | Language on first run (`en` or `he`); the sidebar button changes it afterwards |

Per project, an optional `app.json` in the project folder:

```json
{ "extraAllowedTools": ["Bash(pytest*)", "Bash(dotnet test*)"], "autoResetTokens": 200000 }
```

`extraAllowedTools` adds to the default allow-list; `autoResetTokens` is the context size after which the next message starts a fresh conversation (`0` turns it off).

## Security model — read this before using it

- **Local only.** The server listens on `127.0.0.1`, requires an access token (cookie, `SameSite=Strict`), and checks the `Host` and `Origin` headers. Do not expose the port to a network.
- **API-based agents** (GPT, Gemini, local) are confined by the app itself: file tools only, limited to `project/` and `code/`, no shell, no delete, secret-looking files hidden. The key is read from an environment variable at request time and redacted from errors.
- **Agents can edit files** in the project's command-center folder and its code folder. Reads, edits, web search and a short list of safe commands are pre-approved; `git push`, `git commit`, `git reset`, deleting files, `curl`/`wget`, publishing and deploying are **always denied**. Anything else is simply refused (there is no approval prompt in the chat).
- **Telegram task intake is a remote control for your agents.** It is off unless you enable it, only your own private chat is obeyed, and old messages are ignored, but anyone who controls your Telegram account could then give your agents tasks. Use two-step verification, or leave it off.
- Telegram notifications send a short summary of the agent's last reply to Telegram's servers (turn off with `"includeSummary": false` in `.data/telegram.json`).
- The message database and token are plain files in `.data/`. Keep them out of git and out of cloud-synced folders.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Costs and your Claude account

Every message runs the `claude` CLI under your login, so it counts against **your own** plan limits (or API billing if you have an API key configured in your environment). The "estimated cost" under a reply is Claude Code's API-price estimate, not a charge. Several agents in parallel use your limits faster. You are responsible for using this in line with the terms of your Claude plan.

## Limitations

- macOS/Linux untested; the Telegram bot has only been tested against a mock server; the UI has two languages (English, Hebrew).
- A skill attached to an agent is not preloaded when you chat with that agent directly; there it is loaded through the Skill tool, one extra step.
- Agents run one reply at a time per chat; they cannot talk to each other directly (in the room, you tag who should answer next).
- Conversation memory is Claude Code's session resume; long chats get expensive, hence the auto-reset.
- No authentication beyond the local token: this is a single-user tool.

## Tests

```bash
npm test
```

Runs the unit and HTTP tests, including checks that setup never overwrites your files, that every skill an agent mentions ships in `skills/`, that English and Hebrew have the same strings, and that no personal data or secrets ship in this repository.

## Disclaimer

Not affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic. The legal and financial agents provide general information and analysis, not professional advice; check important matters with a licensed professional.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). You may use, modify and distribute it, including commercially, under the terms of that license (it includes an express patent grant and requires you to keep the license and notices). Provided "as is", without warranties.
