import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateAgent, addAgent, removeAgent, restoreAgent, loadTeam, customAliases, agentMarkdown, MARKER, PRESETS } from "./team.mjs";
import { parseMentions, buildArgs, isValidChatTarget, isValidTarget } from "./lib.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "team-test-"));
const good = { id: "researcher", name: "Researcher", description: "Finds and summarizes sources", instructions: "You research topics and cite sources.", preset: "read-only" };

test("validateAgent: ids, reserved names, lengths, presets", () => {
  assert.equal(validateAgent(good, []).id, "researcher");
  for (const id of ["", "a", "Bad Id", "1abc", "has_underscore", "../x", "x".repeat(41), null]) assert.equal(validateAgent({ ...good, id }, []).code, "bad_id", String(id));
  for (const id of ["lead", "room", "developer", "sales-advisor", "system", "app"]) assert.equal(validateAgent({ ...good, id }, []).code, "reserved", id);
  assert.equal(validateAgent(good, ["researcher"]).code, "exists");
  assert.equal(validateAgent({ ...good, preset: "root" }, []).code, "bad_preset");
  assert.equal(validateAgent({ ...good, name: "x".repeat(41) }, []).code, "bad_name");
  assert.equal(validateAgent({ ...good, instructions: "x".repeat(8001) }, []).code, "too_long");
  assert.equal(validateAgent({ ...good, id: "  Researcher " }, []).id, "researcher", "trimmed and lower-cased");
});

test("agentMarkdown: valid frontmatter, quoted description, tools per preset, marker and team rules", () => {
  const evil = 'Line1\n---\nname: hacker\n"quoted": yes';
  const md = agentMarkdown({ id: "researcher", description: evil.replace(/\s+/g, " "), preset: "read-only" }, "Do the thing.");
  const fm = md.split(/^---$/m)[1];
  assert.match(fm, /^name: researcher$/m);
  assert.match(fm, new RegExp("^tools: " + PRESETS["read-only"].replace(/[,]/g, ",") + "$", "m"));
  assert.equal((fm.match(/^name:/gm) || []).length, 1, "a hostile description cannot inject another key");
  assert.ok(md.includes(MARKER) && md.includes("Never commit, push, deploy"));
  assert.ok(!/^tools:/m.test(agentMarkdown({ id: "dev-helper", description: "d", preset: "developer" }, "x")), "developer preset omits the tools line");
});

test("addAgent: writes the definition and roster, never overwrites an existing file, can register an existing agent", () => {
  const root = tmp(), home = tmp();
  const r = addAgent({ root, claudeHome: home, body: good });
  assert.equal(r.status, 201, r.error); assert.equal(r.wroteFile, true);
  const file = path.join(home, "agents", "researcher.md");
  assert.ok(fs.readFileSync(file, "utf8").includes(MARKER));
  assert.deepEqual(loadTeam(root).agents.map((a) => a.id), ["researcher"]);
  assert.equal(addAgent({ root, claudeHome: home, body: good }).status, 409, "same id twice");
  // somebody's own agent with the same id is never overwritten
  fs.writeFileSync(path.join(home, "agents", "mine.md"), '---\nname: mine\ndescription: "My own agent"\n---\nHello');
  const clash = addAgent({ root, claudeHome: home, body: { ...good, id: "mine" } });
  assert.equal(clash.status, 409); assert.equal(clash.code, "file_exists");
  assert.equal(fs.readFileSync(path.join(home, "agents", "mine.md"), "utf8").includes("Hello"), true);
  // ...but it can be added to the team as it is (no instructions)
  const reg = addAgent({ root, claudeHome: home, body: { id: "mine", name: "Mine" } });
  assert.equal(reg.status, 201, reg.error); assert.equal(reg.wroteFile, false); assert.equal(reg.agent.description, "My own agent");
  assert.equal(addAgent({ root, claudeHome: home, body: { id: "ghost", description: "d" } }).code, "no_instructions");
  assert.equal(addAgent({ root, claudeHome: home, body: { id: "nodesc", instructions: "x" } }).code, "no_description");
});

test("removeAgent: deletes only definitions this app created", () => {
  const root = tmp(), home = tmp();
  addAgent({ root, claudeHome: home, body: good });
  fs.mkdirSync(path.join(home, "agents"), { recursive: true });
  fs.writeFileSync(path.join(home, "agents", "mine.md"), '---\nname: mine\ndescription: "x"\n---\nMy own');
  addAgent({ root, claudeHome: home, body: { id: "mine" } });
  assert.equal(removeAgent({ root, claudeHome: home, id: "researcher" }).deletedFile, true);
  assert.ok(!fs.existsSync(path.join(home, "agents", "researcher.md")));
  assert.equal(removeAgent({ root, claudeHome: home, id: "mine" }).deletedFile, false);
  assert.ok(fs.existsSync(path.join(home, "agents", "mine.md")), "the user's own file stays");
  assert.deepEqual(loadTeam(root).agents, []);
  // a built-in is only hidden: its file stays, it can be restored, and junk in team.json is ignored
  fs.writeFileSync(path.join(home, "agents", "developer.md"), "---\nname: developer\n---\nYou code.");
  const r = removeAgent({ root, claudeHome: home, id: "developer" });
  assert.equal(r.status, 200); assert.equal(r.deletedFile, false); assert.equal(r.hidden, true);
  assert.ok(fs.existsSync(path.join(home, "agents", "developer.md")), "a built-in's file is never deleted");
  assert.deepEqual(loadTeam(root).hidden, ["developer"]);
  assert.equal(removeAgent({ root, claudeHome: home, id: "developer" }).status, 404, "already removed");
  assert.equal(restoreAgent({ root, id: "developer" }).status, 200);
  assert.deepEqual(loadTeam(root).hidden, []);
  assert.equal(restoreAgent({ root, id: "developer" }).status, 404, "nothing to restore");
  assert.equal(restoreAgent({ root, id: "researcher" }).status, 404, "only built-ins are restored");
  fs.writeFileSync(path.join(root, "team.json"), JSON.stringify({ agents: [], hidden: ["developer", "developer", "lead", "room", "../x", 7] }));
  assert.deepEqual(loadTeam(root).hidden, ["developer"], "only real built-in ids, once each; lead and room cannot be hidden");
});

test("roster is tolerant of junk and reserved ids; custom agents work with mentions, targets and --agent", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "team.json"), JSON.stringify({ agents: [{ id: "developer" }, { id: "Bad Id" }, null, { id: "researcher", name: "Researcher", hue: "nope", preset: "weird" }] }));
  const team = loadTeam(root);
  assert.deepEqual(team.agents.map((a) => a.id), ["researcher"]);
  assert.equal(team.agents[0].preset, "read-only"); assert.match(team.agents[0].hue, /^#[0-9a-f]{6}$/i);
  fs.writeFileSync(path.join(root, "team.json"), "{not json");
  assert.deepEqual(loadTeam(root).agents, []);
  const aliases = customAliases({ agents: [{ id: "researcher", name: "Scholar" }, { id: "two-words", name: "Two Words" }] });
  assert.deepEqual(parseMentions("@scholar and @researcher please, @two-words too", aliases).agents, ["researcher", "two-words"]);
  assert.deepEqual(parseMentions("@nobody", aliases).unknown, ["nobody"]);
  assert.ok(isValidChatTarget("researcher", ["researcher"]) && !isValidChatTarget("researcher"));
  assert.ok(isValidTarget("researcher", ["researcher"]) && !isValidTarget("researcher"));
  assert.ok(buildArgs({ target: "researcher", agents: ["researcher"] }).includes("--agent"));
  assert.ok(!buildArgs({ target: "researcher" }).includes("--agent"), "unknown ids are never passed to --agent");
  const denied = (a) => a[a.indexOf("--disallowedTools") + 1];
  assert.ok(denied(buildArgs({ target: "lead", blockedAgents: ["developer", "legal-advisor"] })).endsWith(",Agent(developer),Agent(legal-advisor)"), "removed agents cannot be delegated to");
  assert.ok(!denied(buildArgs({ target: "lead", blockedAgents: ["x),Bash(*", "Bad"] })).includes("Agent("), "only valid ids become rules");
});
