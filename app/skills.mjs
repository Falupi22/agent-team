// Skills: list what is installed (your own and plugin skills), create and delete the ones this app made,
// and attach skills to an agent through the official `skills:` list in the agent's frontmatter
// (Claude Code preloads the full text of those skills into the agent's context at startup).
import fs from "node:fs";
import path from "node:path";

export const SKILL_MARKER = "<!-- agent-team:skill -->";
const SKILL_ID = /^[a-z][a-z0-9-]{1,63}$/;                    // ids this app creates
const ATTACHABLE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,100}$/;     // ids that may appear in an agent's list (plugin skills have a colon)
const MAX_ATTACHED = 32;                                      // Claude Code uses at most the first 32

const clean = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\r\n?/g, "\n");

// Reads `key: value` pairs from the frontmatter of a SKILL.md / agent .md (values may be JSON-quoted or folded with > or |).
export function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  if (!m) return { fields: {}, end: 0 };
  const lines = m[1].split("\n"), fields = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][+-]?$/.test(v)) { const parts = []; while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim()); v = parts.join(" "); }
    else if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { /* keep raw */ } }
    else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    fields[kv[1]] = v;
  }
  return { fields, end: m[0].length };
}

function readSkillFile(file, id, source) {
  try {
    const text = fs.readFileSync(file, "utf8"), { fields } = parseFrontmatter(text);
    const body = text.replace(/^---[\s\S]*?\n---\n?/, "").trim();
    const description = String(fields.description || body.split("\n").find((l) => l.trim()) || "").replace(/\s+/g, " ").slice(0, 400);
    return { id, name: String(fields.name || id), description, source, managed: text.includes(SKILL_MARKER) };
  } catch { return null; }
}

// Your own skills: <claudeHome>/skills/<id>/SKILL.md. Plugin skills (best effort): <claudeHome>/plugins/**/skills/<id>/SKILL.md, shown as plugin:id.
export function listSkills(claudeHome) {
  const out = new Map();
  const mine = path.join(claudeHome, "skills");
  try {
    for (const d of fs.readdirSync(mine, { withFileTypes: true })) {
      if (!d.isDirectory() || !ATTACHABLE.test(d.name)) continue;
      const s = readSkillFile(path.join(mine, d.name, "SKILL.md"), d.name, "user");
      if (s) out.set(s.id, s);
    }
  } catch { /* no skills folder yet */ }
  const cache = path.join(claudeHome, "plugins", "cache");
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.name === "skills") {
        const plugin = path.relative(cache, dir).split(path.sep)[1] || path.relative(cache, dir).split(path.sep)[0];
        for (const s of fs.readdirSync(p, { withFileTypes: true })) {
          if (!s.isDirectory() || !ATTACHABLE.test(s.name) || !plugin || !ATTACHABLE.test(plugin)) continue;
          const id = `${plugin}:${s.name}`;
          if (out.has(id)) continue;
          const sk = readSkillFile(path.join(p, s.name, "SKILL.md"), id, "plugin");
          if (sk) out.set(id, sk);
        }
      } else walk(p, depth + 1);
    }
  };
  walk(cache, 0);
  return [...out.values()].sort((a, b) => (a.source === b.source ? a.id.localeCompare(b.id) : a.source === "user" ? -1 : 1));
}

export function validateSkill(body, takenIds = []) {
  const bad = (code, error) => ({ code, error });
  const id = String(body?.id ?? "").trim().toLowerCase();
  if (!SKILL_ID.test(id)) return bad("bad_skill_id", "Id: 2-64 characters, lower-case letters, digits and -, starting with a letter");
  if (takenIds.includes(id)) return bad("skill_exists", "A skill with this id already exists");
  const description = clean(body?.description).replace(/\s+/g, " ").trim();
  if (!description) return bad("no_description", "A short description is required: it tells Claude when to use the skill");
  if (description.length > 500) return bad("skill_bad_description", "Description: up to 500 characters");
  const instructions = clean(body?.instructions).trim();
  if (!instructions) return bad("no_skill_instructions", "Instructions are required");
  if (instructions.length > 20000) return bad("skill_too_long", "Instructions: up to 20000 characters");
  return { id, description, instructions };
}

export function skillMarkdown(s) {
  return ["---", `name: ${s.id}`, `description: ${JSON.stringify(s.description)}`, "---", SKILL_MARKER, "", s.instructions.trim(), ""].join("\n");
}

export function createSkill({ claudeHome, body }) {
  const v = validateSkill(body, listSkills(claudeHome).map((s) => s.id));
  if (v.error) return { status: v.code === "skill_exists" ? 409 : 400, code: v.code, error: v.error };
  const dir = path.join(claudeHome, "skills", v.id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), skillMarkdown(v), { flag: "wx" });
  } catch (e) { return { status: e.code === "EEXIST" ? 409 : 500, code: e.code === "EEXIST" ? "skill_exists" : "write_failed", error: e.message }; }
  return { status: 201, skill: readSkillFile(path.join(dir, "SKILL.md"), v.id, "user") };
}

// Deletes only a skill this app created (it carries the marker); other files in the folder are never touched.
export function removeSkill({ claudeHome, id }) {
  if (!SKILL_ID.test(id)) return { status: 404, code: "unknown_skill", error: "Unknown skill" };
  const dir = path.join(claudeHome, "skills", id), file = path.join(dir, "SKILL.md");
  let text; try { text = fs.readFileSync(file, "utf8"); } catch { return { status: 404, code: "unknown_skill", error: "Unknown skill" }; }
  if (!text.includes(SKILL_MARKER)) return { status: 403, code: "not_managed", error: "This skill was not created by this app, so it is not deleted here" };
  fs.rmSync(file);
  try { fs.rmdirSync(dir); } catch { /* other files in the folder: leave them */ }
  return { status: 200 };
}

// ---- attaching skills to an agent: the `skills:` list in the agent file's frontmatter ----
const agentFile = (claudeHome, id) => path.join(claudeHome, "agents", id + ".md");

function skillsBlock(lines) {  // finds the `skills:` key inside the frontmatter lines; returns { start, end, items }
  const start = lines.findIndex((l) => /^skills:\s*/.test(l));
  if (start < 0) return null;
  const items = []; let end = start + 1;
  const inline = lines[start].replace(/^skills:\s*/, "").trim();
  if (inline) for (const x of inline.replace(/^\[|\]$/g, "").split(",")) { const t = x.trim().replace(/^["']|["']$/g, ""); if (t) items.push(t); }
  while (end < lines.length && /^\s+(-\s*)?\S/.test(lines[end]) || end < lines.length && /^\s*$/.test(lines[end]) && end + 1 < lines.length && /^\s+-/.test(lines[end + 1])) {
    const m = /^\s+-\s*(.+?)\s*$/.exec(lines[end]); if (m) items.push(m[1].replace(/^["']|["']$/g, "")); end++;
  }
  return { start, end, items };
}

export function getAgentSkills(claudeHome, id) {
  let text; try { text = fs.readFileSync(agentFile(claudeHome, id), "utf8").replace(/\r\n?/g, "\n"); } catch { return null; }
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) return { attached: [], tools: null };
  const lines = m[1].split("\n"), b = skillsBlock(lines);
  const tools = /^tools:\s*(.*)$/m.exec(m[1]);
  return { attached: b ? b.items : [], tools: tools ? tools[1].trim() : null };
}

// Two things are written, because Claude Code treats the two ways of running an agent differently (verified with real runs):
//  1) `skills:` in the frontmatter: the full text of each skill is preloaded when the agent is called as a SUBAGENT (for example delegated by the team lead).
//  2) a short marked block at the top of the body: when the agent runs as the MAIN agent (direct chat, team room) `skills:` is not preloaded,
//     so the block tells it to load them with the Skill tool. If the agent has a `tools:` list without Skill, Skill is added (and removed again on detach).
const BLOCK_RE = /<!-- agent-team:skills( added-skill-tool)? -->\n[\s\S]*?<!-- \/agent-team:skills -->\n(?:\n)?/;
const skillBlock = (ids, addedTool) => `<!-- agent-team:skills${addedTool ? " added-skill-tool" : ""} -->\nSkills attached by the team app: ${ids.map((s) => "`" + s + "`").join(", ")}. At the start of each task, if their content is not already in your context, load each one with the Skill tool and follow it.\n<!-- /agent-team:skills -->\n\n`;

export function setAgentSkills({ claudeHome, id, skills }) {
  const file = agentFile(claudeHome, id);
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch { return { status: 404, code: "no_agent_file", error: `No agent file: ${file}` }; }
  if (!Array.isArray(skills) || skills.length > MAX_ATTACHED || skills.some((s) => typeof s !== "string" || !ATTACHABLE.test(s))) return { status: 400, code: "bad_skills", error: `Skills must be a list of up to ${MAX_ATTACHED} valid skill ids` };
  const unique = [...new Set(skills)];
  const known = new Set(listSkills(claudeHome).filter((s) => s.source === "user").map((s) => s.id));  // only your own skills can be preloaded by name
  const current = getAgentSkills(claudeHome, id)?.attached || [];
  const unknown = unique.filter((s) => !known.has(s) && !current.includes(s));  // an id already attached may stay even if its skill vanished
  if (unknown.length) return { status: 400, code: "unknown_skill", error: `Unknown skill: ${unknown.join(", ")}` };
  const eol = raw.includes("\r\n") ? "\r\n" : "\n", text = raw.replace(/\r\n?/g, "\n");
  const m = /^(\uFEFF?---\n)([\s\S]*?)(\n---(?:\n|$))/.exec(text);
  if (!m) return { status: 409, code: "no_frontmatter", error: "The agent file has no frontmatter, so it is left as it is" };
  const lines = m[2].split("\n"), b = skillsBlock(lines);
  // frontmatter: the skills list
  const list = unique.length ? ["skills:", ...unique.map((s) => `  - ${s}`)] : [];
  if (b) lines.splice(b.start, b.end - b.start, ...list); else lines.push(...list);
  // body: the marked block, and the Skill tool if the agent has a tools list without it
  let body = text.slice(m[0].length);
  const old = BLOCK_RE.exec(body), hadAdded = !!(old && old[1]);
  if (old) body = body.replace(BLOCK_RE, "");
  const ti = lines.findIndex((l) => /^tools:\s*\S/.test(l));
  let added = false;
  if (ti >= 0) {
    const has = /\bSkill\b/.test(lines[ti]);
    if (unique.length && !has) { lines[ti] = lines[ti].replace(/\s+$/, "") + ", Skill"; added = true; }
    else if (unique.length && has) added = hadAdded;                                    // Skill was ours before: keep the flag
    else if (!unique.length && hadAdded) lines[ti] = lines[ti].replace(/,\s*Skill\s*$/, "");   // detaching everything: undo what we added
  }
  if (unique.length) body = skillBlock(unique, added) + body;
  const next = (m[1] + lines.join("\n") + m[3] + body).replace(/\n/g, eol);
  if (next === raw) return { status: 200, attached: unique, changed: false };
  const bak = file + ".agent-team.bak";                          // one backup of the file as you had it; not an .md, so Claude Code ignores it
  if (!fs.existsSync(bak)) fs.writeFileSync(bak, raw);
  fs.writeFileSync(file, next);
  return { status: 200, attached: unique, changed: true, addedSkillTool: added };
}
