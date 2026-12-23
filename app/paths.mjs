// Where things live. The repository holds only code; everything personal lives in the workspace folder.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, "..");
// Your projects (one folder each) and the registry. Override with AGENT_TEAM_ROOT.
export const ROOT = process.env.AGENT_TEAM_ROOT ? path.resolve(process.env.AGENT_TEAM_ROOT) : path.join(os.homedir(), "agent-team-workspace");
// Token, message database, Telegram settings. Private: never commit. Override with AGENT_APP_DATA.
export const DATA = process.env.AGENT_APP_DATA ? path.resolve(process.env.AGENT_APP_DATA) : path.join(ROOT, ".data");
// The folder copied for every new project. Override with AGENT_TEMPLATE_DIR.
export const TEMPLATE = process.env.AGENT_TEMPLATE_DIR ? path.resolve(process.env.AGENT_TEMPLATE_DIR) : path.join(REPO, "templates", "project");
export const REGISTRY_TEMPLATE = path.join(REPO, "templates", "REGISTRY.md");
// The default agents and skills that ship with the app (override the folder with AGENT_DEFAULTS_DIR, which holds agents/ and skills/).
const DEFAULTS = process.env.AGENT_DEFAULTS_DIR ? path.resolve(process.env.AGENT_DEFAULTS_DIR) : REPO;
export const AGENTS_DIR = path.join(DEFAULTS, "agents");
export const SKILLS_DIR = path.join(DEFAULTS, "skills");
// Where Claude Code reads agents from. Override with CLAUDE_HOME.
export const CLAUDE_HOME = process.env.CLAUDE_HOME ? path.resolve(process.env.CLAUDE_HOME) : path.join(os.homedir(), ".claude");
