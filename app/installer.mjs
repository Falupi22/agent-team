// Installs the default agents and skills that ship with the app into the Claude folder.
// Never overwrites or deletes: a file with the same name and different content is skipped unless force is set.
import fs from "node:fs";
import path from "node:path";

const same = (a, b) => fs.readFileSync(a, "utf8") === fs.readFileSync(b, "utf8");

// What ships: agents/<name>.md and skills/<name>/SKILL.md
export function shipped({ agentsDir, skillsDir }) {
  const agents = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).filter((n) => n.endsWith(".md")).sort() : [];
  const skills = fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir).filter((n) => fs.existsSync(path.join(skillsDir, n, "SKILL.md"))).sort() : [];
  return { agents, skills };
}

// For the tutorial: how much of the default set is already in place?
export function defaultsStatus({ agentsDir, skillsDir, claudeHome }) {
  const s = shipped({ agentsDir, skillsDir });
  if (!s.agents.length && !s.skills.length) return { available: false, agents: { total: 0, present: 0, missing: [] }, skills: { total: 0, present: 0, missing: [] } };
  const missingAgents = s.agents.filter((n) => !fs.existsSync(path.join(claudeHome, "agents", n)));
  const missingSkills = s.skills.filter((n) => !fs.existsSync(path.join(claudeHome, "skills", n, "SKILL.md")));
  return {
    available: true,
    agents: { total: s.agents.length, present: s.agents.length - missingAgents.length, missing: missingAgents.map((n) => n.replace(/\.md$/, "")) },
    skills: { total: s.skills.length, present: s.skills.length - missingSkills.length, missing: missingSkills },
  };
}

export function installDefaults({ agentsDir, skillsDir, claudeHome, force = false, dry = false, say = () => {} }) {
  const s = shipped({ agentsDir, skillsDir });
  const out = { agents: { installed: 0, same: 0, skipped: [] }, skills: { installed: 0, same: 0, skipped: [] } };
  const place = (kind, name, from, to) => {
    if (!fs.existsSync(to)) { say(`install ${kind}`.padEnd(18) + name); if (!dry) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); } out[kind + "s"].installed++; return; }
    if (same(from, to)) { out[kind + "s"].same++; return; }
    if (force) { say(`overwrite ${kind}`.padEnd(18) + name + " (--force-agents)"); if (!dry) fs.copyFileSync(from, to); out[kind + "s"].installed++; }
    else out[kind + "s"].skipped.push(name.replace(/\.md$/, ""));
  };
  for (const n of s.agents) place("agent", n, path.join(agentsDir, n), path.join(claudeHome, "agents", n));
  for (const n of s.skills) place("skill", n, path.join(skillsDir, n, "SKILL.md"), path.join(claudeHome, "skills", n, "SKILL.md"));
  return out;
}
