#!/usr/bin/env node
// One-time setup. Safe to re-run: it never overwrites or deletes anything.
//   node scripts/setup.mjs [--dry-run] [--force-agents] [--claude-home DIR] [--workspace DIR]
// 1) creates the workspace folder (your projects and private data live there, not in this repo)
// 2) copies templates/REGISTRY.md into it if it has none
// 3) installs the agents from ./agents into <claude home>/agents and the default skills from ./skills into <claude home>/skills
//    (skips ones that already exist and differ, unless --force-agents)
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
if (opt("--claude-home")) process.env.CLAUDE_HOME = opt("--claude-home");
if (opt("--workspace")) process.env.AGENT_TEAM_ROOT = opt("--workspace");
const { ROOT, REGISTRY_TEMPLATE, AGENTS_DIR, SKILLS_DIR, CLAUDE_HOME } = await import("../app/paths.mjs");
const { installDefaults } = await import("../app/installer.mjs");
const dry = flag("--dry-run"), force = flag("--force-agents");
const say = (m) => console.log((dry ? "[dry run] " : "") + m);

if (!fs.existsSync(ROOT)) { say(`create workspace  ${ROOT}`); if (!dry) fs.mkdirSync(ROOT, { recursive: true }); }
else say(`workspace exists  ${ROOT}`);

const reg = path.join(ROOT, "REGISTRY.md");
if (!fs.existsSync(reg)) { say(`create registry   ${reg}`); if (!dry) fs.copyFileSync(REGISTRY_TEMPLATE, reg); }
else say(`registry exists   ${reg}`);

const target = path.join(CLAUDE_HOME, "agents");
if (!fs.existsSync(target)) { say(`create folder     ${target}`); if (!dry) fs.mkdirSync(target, { recursive: true }); }
const r = installDefaults({ agentsDir: AGENTS_DIR, skillsDir: SKILLS_DIR, claudeHome: CLAUDE_HOME, force, dry, say });
console.log(`\nAgents: ${r.agents.installed} installed, ${r.agents.same} already up to date, ${r.agents.skipped.length} skipped.`);
if (r.agents.skipped.length) console.log(`Skipped because you already have a different file with the same name (yours was kept):\n  ${r.agents.skipped.join(", ")}\nRe-run with --force-agents to replace them, or rename one of them.`);
console.log(`Skills: ${r.skills.installed} installed, ${r.skills.same} already up to date, ${r.skills.skipped.length} skipped.`);
if (r.skills.skipped.length) console.log(`Skipped (you already have a different skill with that name): ${r.skills.skipped.join(", ")}`);
console.log(`\nNext:\n  npm start                      # start the web app\n  node scripts/new-project.mjs my-app /path/to/code   # or use "Add project" in the UI`);
