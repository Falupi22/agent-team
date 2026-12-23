import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFrontmatter, listSkills, createSkill, removeSkill, getAgentSkills, setAgentSkills, skillMarkdown, SKILL_MARKER } from "./skills.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "skills-test-"));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const good = { id: "my-skill", description: "Use when reviewing invoices", instructions: "Check totals.\nCheck VAT." };

test("parseFrontmatter: plain, quoted, folded and missing", () => {
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: "Say \\"hi\\""\n---\nbody').fields, { name: "a", description: 'Say "hi"' });
  assert.equal(parseFrontmatter("---\nname: a\ndescription: >\n  first line\n  second line\n---\n").fields.description, "first line second line");
  assert.equal(parseFrontmatter("---\r\nname: a\r\n---\r\n").fields.name, "a", "CRLF files");
  assert.deepEqual(parseFrontmatter("no frontmatter here").fields, {});
});

test("listSkills: your skills and plugin skills, with sources; junk is ignored", () => {
  const home = tmp();
  write(path.join(home, "skills", "alpha", "SKILL.md"), '---\nname: alpha\ndescription: "Alpha does A"\n---\nBody');
  write(path.join(home, "skills", "no-file", "README.md"), "x");
  write(path.join(home, "skills", "Bad Name", "SKILL.md"), "---\nname: x\n---\n");
  write(path.join(home, "plugins", "cache", "market", "legal", "1.0.0", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Reviews things\n---\n");
  write(path.join(home, "plugins", "cache", "market", "legal", "1.0.0", "node_modules", "skills", "x", "SKILL.md"), "---\nname: x\n---\n");
  const list = listSkills(home);
  assert.deepEqual(list.map((s) => `${s.source}:${s.id}`), ["user:alpha", "plugin:legal:review"]);
  assert.equal(list[0].description, "Alpha does A"); assert.equal(list[0].managed, false);
  assert.deepEqual(listSkills(path.join(home, "nothing-here")), []);
});

test("createSkill: writes SKILL.md with a marker, quotes the description, never overwrites", () => {
  const home = tmp();
  const r = createSkill({ claudeHome: home, body: { ...good, description: 'Use "quotes": and\nnewlines' } });
  assert.equal(r.status, 201, r.error);
  const text = fs.readFileSync(path.join(home, "skills", "my-skill", "SKILL.md"), "utf8");
  assert.ok(text.includes(SKILL_MARKER));
  assert.equal(parseFrontmatter(text).fields.description, 'Use "quotes": and newlines', "hostile characters stay inside the description");
  assert.equal(r.skill.managed, true);
  assert.equal(createSkill({ claudeHome: home, body: good }).code, "skill_exists");
  write(path.join(home, "skills", "mine", "SKILL.md"), "---\nname: mine\n---\nMy own");
  assert.equal(createSkill({ claudeHome: home, body: { ...good, id: "mine" } }).status, 409, "somebody's own skill is not overwritten");
  assert.ok(fs.readFileSync(path.join(home, "skills", "mine", "SKILL.md"), "utf8").includes("My own"));
  for (const [body, code] of [[{ ...good, id: "Bad Id" }, "bad_skill_id"], [{ ...good, id: "../x" }, "bad_skill_id"], [{ ...good, id: "nodesc", description: "" }, "no_description"], [{ ...good, id: "noinstr", instructions: " " }, "no_skill_instructions"], [{ ...good, id: "big", instructions: "x".repeat(20001) }, "skill_too_long"], [{ ...good, id: "wide", description: "x".repeat(501) }, "skill_bad_description"]])
    assert.equal(createSkill({ claudeHome: home, body }).code, code, code);
  assert.ok(skillMarkdown({ id: "a", description: "d", instructions: "i" }).startsWith("---\nname: a\n"));
});

test("removeSkill: only skills this app created; other files in the folder survive", () => {
  const home = tmp();
  createSkill({ claudeHome: home, body: good });
  write(path.join(home, "skills", "my-skill", "extra.txt"), "keep me");
  assert.equal(removeSkill({ claudeHome: home, id: "my-skill" }).status, 200);
  assert.ok(!fs.existsSync(path.join(home, "skills", "my-skill", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(home, "skills", "my-skill", "extra.txt")), "unrelated files are never deleted");
  write(path.join(home, "skills", "mine", "SKILL.md"), "---\nname: mine\n---\nMy own");
  const r = removeSkill({ claudeHome: home, id: "mine" });
  assert.equal(r.status, 403); assert.equal(r.code, "not_managed");
  assert.ok(fs.existsSync(path.join(home, "skills", "mine", "SKILL.md")));
  assert.equal(removeSkill({ claudeHome: home, id: "../etc" }).status, 404);
  assert.equal(removeSkill({ claudeHome: home, id: "ghost" }).status, 404);
});

const AGENT = '---\nname: helper\ndescription: "Helps"\ntools: Read, Grep\nmodel: inherit\n---\nYou help.\n\n## Rules\n- Be kind\n';
function setup() {
  const home = tmp();
  createSkill({ claudeHome: home, body: good }); createSkill({ claudeHome: home, body: { ...good, id: "second-skill" } });
  write(path.join(home, "plugins", "cache", "m", "legal", "1", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: R\n---\n");
  write(path.join(home, "agents", "helper.md"), AGENT);
  return home;
}

test("setAgentSkills: adds, replaces and removes the skills; Skill tool added and undone; the rest of the file stays identical", () => {
  const home = setup(), file = path.join(home, "agents", "helper.md");
  const read = () => fs.readFileSync(file, "utf8");
  let r = setAgentSkills({ claudeHome: home, id: "helper", skills: ["my-skill", "second-skill", "my-skill"] });
  assert.equal(r.status, 200, r.error); assert.deepEqual(r.attached, ["my-skill", "second-skill"], "duplicates collapse"); assert.equal(r.addedSkillTool, true);
  let after = read();
  assert.match(after, /^tools: Read, Grep, Skill$/m, "the Skill tool was added because the agent has a tools list");
  assert.match(after, /^skills:\n  - my-skill\n  - second-skill\n---\n<!-- agent-team:skills added-skill-tool -->\n.*`my-skill`, `second-skill`.*Skill tool.*\n<!-- \/agent-team:skills -->\n\nYou help\./m, "list in the frontmatter, instruction block right after it");
  assert.equal((after.match(/agent-team:skills/g) || []).length, 2, "exactly one block");
  assert.deepEqual(getAgentSkills(home, "helper"), { attached: ["my-skill", "second-skill"], tools: "Read, Grep, Skill" });
  r = setAgentSkills({ claudeHome: home, id: "helper", skills: ["second-skill"] });
  after = read();
  assert.deepEqual(getAgentSkills(home, "helper").attached, ["second-skill"]);
  assert.equal((after.match(/agent-team:skills/g) || []).length, 2, "replacing does not duplicate the block");
  assert.match(after, /^tools: Read, Grep, Skill$/m, "Skill is not added twice");
  assert.ok(after.includes("You help.\n\n## Rules\n- Be kind\n"), "the agent's own text is untouched");
  setAgentSkills({ claudeHome: home, id: "helper", skills: [] });
  assert.equal(read(), AGENT, "removing every skill restores the original text exactly, including the tools line");
  assert.equal(setAgentSkills({ claudeHome: home, id: "helper", skills: [] }).changed, false, "no change, no write");
});

test("setAgentSkills: an agent that already has the Skill tool, or no tools list, is not given a tools line", () => {
  const home = setup(), file = path.join(home, "agents", "helper.md");
  const withSkill = AGENT.replace("tools: Read, Grep", "tools: Read, Skill"), noTools = AGENT.replace("tools: Read, Grep\n", "");
  for (const original of [withSkill, noTools]) {
    fs.writeFileSync(file, original);
    const r = setAgentSkills({ claudeHome: home, id: "helper", skills: ["my-skill"] });
    assert.equal(r.addedSkillTool, false);
    assert.equal((fs.readFileSync(file, "utf8").match(/^tools:/gm) || []).length, original.includes("tools:") ? 1 : 0);
    assert.ok(!fs.readFileSync(file, "utf8").includes("added-skill-tool"));
    setAgentSkills({ claudeHome: home, id: "helper", skills: [] });
    assert.equal(fs.readFileSync(file, "utf8"), original, "detach restores it");
  }
});

test("setAgentSkills: keeps CRLF files CRLF, backs up once, and reads the inline form", () => {
  const home = setup(), file = path.join(home, "agents", "helper.md");
  fs.writeFileSync(file, AGENT.replace(/\n/g, "\r\n"));
  setAgentSkills({ claudeHome: home, id: "helper", skills: ["my-skill"] });
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!/[^\r]\n/.test(text), "no bare LF introduced");
  assert.equal(fs.readFileSync(file + ".agent-team.bak", "utf8"), AGENT.replace(/\n/g, "\r\n"), "backup is the file as you had it");
  setAgentSkills({ claudeHome: home, id: "helper", skills: ["second-skill"] });
  assert.equal(fs.readFileSync(file + ".agent-team.bak", "utf8"), AGENT.replace(/\n/g, "\r\n"), "the backup is not overwritten by later edits");
  fs.writeFileSync(file, AGENT.replace("model: inherit", "skills: my-skill, second-skill\nmodel: inherit"));
  assert.deepEqual(getAgentSkills(home, "helper").attached, ["my-skill", "second-skill"]);
  setAgentSkills({ claudeHome: home, id: "helper", skills: ["my-skill"] });
  assert.equal((fs.readFileSync(file, "utf8").match(/^skills:/gm) || []).length, 1);
});

test("setAgentSkills: rejects unknown ids, plugin skills, junk, oversize lists and files without frontmatter", () => {
  const home = setup();
  for (const [skills, code] of [[["ghost"], "unknown_skill"], [["legal:review"], "unknown_skill"], [["../x"], "bad_skills"], [["a b"], "bad_skills"], [[1], "bad_skills"], ["my-skill", "bad_skills"], [Array.from({ length: 33 }, (_, i) => "s" + i), "bad_skills"]])
    assert.equal(setAgentSkills({ claudeHome: home, id: "helper", skills }).code, code, JSON.stringify(skills).slice(0, 40));
  assert.equal(fs.readFileSync(path.join(home, "agents", "helper.md"), "utf8"), AGENT, "failed requests change nothing");
  assert.equal(setAgentSkills({ claudeHome: home, id: "nobody", skills: [] }).code, "no_agent_file");
  write(path.join(home, "agents", "plain.md"), "Just text, no frontmatter");
  assert.equal(setAgentSkills({ claudeHome: home, id: "plain", skills: ["my-skill"] }).code, "no_frontmatter");
  assert.equal(fs.readFileSync(path.join(home, "agents", "plain.md"), "utf8"), "Just text, no frontmatter");
  assert.equal(getAgentSkills(home, "nobody"), null);
});
