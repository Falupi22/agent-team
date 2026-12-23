#!/usr/bin/env node
// Create a project folder from the template:  node scripts/new-project.mjs <name> [code-path]
import { ROOT, TEMPLATE } from "../app/paths.mjs";
import { addProject } from "../app/projects.mjs";

const [name, codePath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!name) { console.error("Usage: node scripts/new-project.mjs <name> [absolute-code-path]"); process.exit(2); }
const r = addProject(ROOT, TEMPLATE, { name, codePath });
if (r.status !== 201) { console.error(`Error: ${r.error}`); process.exit(1); }
console.log(`Created ${ROOT}/${r.name}${r.codePath ? `  (code: ${r.codePath})` : ""}`);
console.log("Start the app (npm start), open the project, and ask the team lead to fill in CONTEXT.md.");
