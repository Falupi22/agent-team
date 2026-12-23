import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (script, args, env) => spawnSync(process.execPath, [path.join(repo, "scripts", script), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "setup-test-"));
const agentFiles = fs.readdirSync(path.join(repo, "agents")).filter((f) => f.endsWith(".md"));

test("setup: creates workspace and registry, installs agents, and never overwrites different agents of the same name", () => {
  const ws = path.join(tmp(), "ws"), home = tmp();
  fs.mkdirSync(path.join(home, "agents"));
  fs.writeFileSync(path.join(home, "agents", "developer.md"), "MY OWN DEVELOPER");
  const r = run("setup.mjs", ["--workspace", ws, "--claude-home", home], {});
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(ws, "REGISTRY.md")));
  assert.equal(fs.readFileSync(path.join(home, "agents", "developer.md"), "utf8"), "MY OWN DEVELOPER", "an existing different agent is kept");
  for (const f of agentFiles.filter((f) => f !== "developer.md")) assert.ok(fs.existsSync(path.join(home, "agents", f)), f);
  assert.match(r.stdout, /Agents: \d+ installed, 0 already up to date, 1 skipped/);
  const skills = fs.readdirSync(path.join(repo, "skills"));
  assert.ok(skills.length >= 8);
  for (const s of skills) assert.ok(fs.existsSync(path.join(home, "skills", s, "SKILL.md")), "skill " + s);
  const again = run("setup.mjs", ["--workspace", ws, "--claude-home", home], {});
  assert.match(again.stdout, /Agents: 0 installed/, "second run changes nothing");
  assert.match(again.stdout, /Skills: 0 installed/);
  const forced = run("setup.mjs", ["--workspace", ws, "--claude-home", home, "--force-agents"], {});
  assert.notEqual(fs.readFileSync(path.join(home, "agents", "developer.md"), "utf8"), "MY OWN DEVELOPER", "--force-agents replaces it");
  assert.equal(forced.status, 0);
});

test("setup --dry-run writes nothing", () => {
  const ws = path.join(tmp(), "ws"), home = path.join(tmp(), "claude");
  const r = run("setup.mjs", ["--dry-run", "--workspace", ws, "--claude-home", home], {});
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(ws) && !fs.existsSync(home));
  assert.match(r.stdout, /\[dry run\]/);
});

test("new-project: creates from the shipped template, fills the placeholders, and refuses duplicates and bad input", () => {
  const ws = path.join(tmp(), "ws"), code = tmp();
  const ok = run("new-project.mjs", ["demo", code], { AGENT_TEAM_ROOT: ws });
  assert.equal(ok.status, 0, ok.stderr);
  const dir = path.join(ws, "demo");
  for (const f of ["CLAUDE.md", "CONTEXT.md", "BOARD.md", "STATUS.md"]) assert.ok(fs.statSync(path.join(dir, f)).size > 0, f + " is not empty");
  assert.ok(fs.existsSync(path.join(dir, "DAILY")));
  const ctx = fs.readFileSync(path.join(dir, "CONTEXT.md"), "utf8");
  assert.ok(ctx.includes(code) && !ctx.includes("<PROJECT_NAME>") && !ctx.includes("<path>"), ctx);
  assert.ok(!fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8").includes("<PROJECT_NAME>"));
  assert.notEqual(run("new-project.mjs", ["demo"], { AGENT_TEAM_ROOT: ws }).status, 0, "duplicate");
  assert.notEqual(run("new-project.mjs", ["../evil"], { AGENT_TEAM_ROOT: ws }).status, 0, "bad name");
  assert.notEqual(run("new-project.mjs", ["x", "relative/path"], { AGENT_TEAM_ROOT: ws }).status, 0, "relative code path");
});

test("shipped files carry no personal data or secrets", () => {
  const skip = new Set(["node_modules", ".git", ".data"]);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => skip.has(e.name) ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const bad = [/talfr/i, /falupi/i, /trek-strava/i, /C:\\Users\\/, /@gmail\.com/i, /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/, /\b(sk|rk)-[A-Za-z0-9_-]{20,}/];
  const hits = [];
  for (const f of walk(repo)) {
    if (f.endsWith("setup.test.mjs")) continue;
    const txt = fs.readFileSync(f, "utf8");
    for (const re of bad) if (re.test(txt)) hits.push(`${path.relative(repo, f)}: ${re}`);
  }
  assert.deepEqual(hits, []);
});

test("every skill the agents mention ships in skills/, and every skill has valid frontmatter", () => {
  const skills = new Map(fs.readdirSync(path.join(repo, "skills")).map((n) => [n, fs.readFileSync(path.join(repo, "skills", n, "SKILL.md"), "utf8")]));
  for (const [n, t] of skills) {
    assert.match(t, new RegExp("^---\\nname: " + n + "\\ndescription: .{20,}\\n---\\n"), "frontmatter of " + n);
  }
  const text = [...fs.readdirSync(path.join(repo, "agents")).map((f) => fs.readFileSync(path.join(repo, "agents", f), "utf8")), fs.readFileSync(path.join(repo, "templates", "project", "CLAUDE.md"), "utf8")].join("\n");
  for (const m of text.matchAll(/`(team-[a-z-]+)`/g)) assert.ok(skills.has(m[1]), "mentioned but missing: " + m[1]);
  // an agent that is told to use a skill must be able to call the Skill tool
  for (const f of fs.readdirSync(path.join(repo, "agents"))) {
    const t = fs.readFileSync(path.join(repo, "agents", f), "utf8"), tools = /^tools:\s*(.+)$/m.exec(t);
    if (/`team-[a-z-]+`/.test(t) && tools) assert.match(tools[1], /\bSkill\b/, f + " mentions a skill but cannot use the Skill tool");
  }
});
