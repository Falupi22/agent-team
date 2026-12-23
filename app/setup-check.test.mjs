import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeStatus } from "./setup-check.mjs";
import { defaultsStatus, installDefaults, shipped } from "./installer.mjs";

const run = (table) => async (args) => table[args.join(" ")] || { code: 1, stdout: "" };

test("claudeStatus: not installed, installed and logged in, installed but logged out, unreadable auth", async () => {
  assert.deepEqual(await claudeStatus(run({})), { found: false });
  const ok = await claudeStatus(run({ "--version": { code: 0, stdout: "2.1.353 (Claude Code)\n" }, "auth status": { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Secret Org", subscriptionType: "pro" }) } }));
  assert.deepEqual(ok, { found: true, version: "2.1.353", loggedIn: true, method: "claude.ai" });
  assert.ok(!JSON.stringify(ok).includes("example.com") && !JSON.stringify(ok).includes("Secret"), "email and organization never leave the module");
  assert.equal((await claudeStatus(run({ "--version": { code: 0, stdout: "2.0.0" }, "auth status": { code: 1, stdout: '{"loggedIn":false}' } }))).loggedIn, false);
  assert.equal((await claudeStatus(run({ "--version": { code: 0, stdout: "2.0.0" }, "auth status": { code: 1, stdout: "not json" } }))).loggedIn, null);
  assert.equal((await claudeStatus(run({ "--version": { code: 0, stdout: "x" }, "auth status": { code: 0, stdout: '{"loggedIn":true,"authMethod":"<script>alert(1)</script>"}' } }))).method, "scriptalert1script", "the method string is sanitized");
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "inst-test-"));
const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
function shippedFixture() {
  const root = tmp(), agentsDir = path.join(root, "agents"), skillsDir = path.join(root, "skills");
  write(path.join(agentsDir, "a1.md"), "A1"); write(path.join(agentsDir, "a2.md"), "A2"); write(path.join(agentsDir, "notes.txt"), "ignored");
  write(path.join(skillsDir, "s1", "SKILL.md"), "S1"); fs.mkdirSync(path.join(skillsDir, "empty-dir"), { recursive: true });
  return { agentsDir, skillsDir };
}

test("shipped/defaultsStatus: counts what ships and what is missing; an install without defaults says so", () => {
  const f = shippedFixture(), home = tmp();
  assert.deepEqual(shipped(f), { agents: ["a1.md", "a2.md"], skills: ["s1"] });
  let st = defaultsStatus({ ...f, claudeHome: home });
  assert.equal(st.available, true); assert.deepEqual(st.agents, { total: 2, present: 0, missing: ["a1", "a2"] }); assert.deepEqual(st.skills, { total: 1, present: 0, missing: ["s1"] });
  write(path.join(home, "agents", "a1.md"), "mine"); st = defaultsStatus({ ...f, claudeHome: home });
  assert.equal(st.agents.present, 1, "a file with the same name counts as present, whatever it contains");
  assert.equal(defaultsStatus({ agentsDir: path.join(home, "nope"), skillsDir: path.join(home, "nope2"), claudeHome: home }).available, false);
});

test("installDefaults: installs missing, keeps yours, replaces only with force, dry run writes nothing", () => {
  const f = shippedFixture(), home = tmp();
  write(path.join(home, "agents", "a1.md"), "MY OWN A1");
  const dry = installDefaults({ ...f, claudeHome: home, dry: true });
  assert.equal(dry.agents.installed, 1); assert.ok(!fs.existsSync(path.join(home, "agents", "a2.md")) && !fs.existsSync(path.join(home, "skills")), "dry run changes nothing");
  const r = installDefaults({ ...f, claudeHome: home });
  assert.deepEqual([r.agents.installed, r.agents.skipped, r.skills.installed], [1, ["a1"], 1]);
  assert.equal(fs.readFileSync(path.join(home, "agents", "a1.md"), "utf8"), "MY OWN A1");
  assert.equal(fs.readFileSync(path.join(home, "skills", "s1", "SKILL.md"), "utf8"), "S1");
  const again = installDefaults({ ...f, claudeHome: home });
  assert.deepEqual([again.agents.installed, again.agents.same, again.skills.same], [0, 1, 1], "second run changes nothing");
  assert.equal(installDefaults({ ...f, claudeHome: home, force: true }).agents.installed, 1);
  assert.equal(fs.readFileSync(path.join(home, "agents", "a1.md"), "utf8"), "A1", "force replaces");
});
