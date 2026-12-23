// Project folders ("command centers"): list, create from the template, validate input.
// Shared by the web app and the command line, so both behave the same.
import fs from "node:fs";
import path from "node:path";
import { isValidProductName, validateNewProduct } from "./lib.mjs";

export function listProjects(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isValidProductName(d.name) && fs.existsSync(path.join(root, d.name, "CLAUDE.md")))
    .map((d) => d.name);
}

const fail = (code, message) => Object.assign(new Error(message), { code });

// Copies the template into <root>/<name> and fills in the placeholders. Throws (with .code) and leaves nothing behind on failure.
export function createProject(root, templateDir, name, codePath) {
  const tplClaude = path.join(templateDir, "CLAUDE.md");
  if (!fs.existsSync(tplClaude) || fs.statSync(tplClaude).size === 0) throw fail("empty_template", `Project template is empty or missing: ${tplClaude}`);
  const dest = path.join(root, name);
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(templateDir, dest, { recursive: true, errorOnExist: true, force: false });
  try {
    fs.mkdirSync(path.join(dest, "DAILY"), { recursive: true });
    const date = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD in local time
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
    for (const file of walk(dest).filter((f) => /\.(md|json|txt)$/i.test(f))) {
      let t = fs.readFileSync(file, "utf8");
      t = t.split("{{NAME}}").join(name).split("<PROJECT_NAME>").join(name).split("{{CODE_PATH}}").join(codePath || "(not set)").split("{{DATE}}").join(date);
      if (codePath) t = t.replace(/(Code path:\*{0,2}[ \t]*)<path>/gi, (_, pre) => pre + codePath); // template style "- Code path: <path>"
      fs.writeFileSync(file, t);
    }
  } catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e; }
}

// Validates input (name, optional code path), then creates the project.
// Returns { status: 201, name, codePath } or { status, code, error }.
export function addProject(root, templateDir, body) {
  const v = validateNewProduct(body, listProjects(root), root);
  if (v.error) return { status: 400, code: v.code, error: v.error };
  if (v.codePath) {
    let st; try { st = fs.statSync(v.codePath); } catch { return { status: 400, code: "no_dir", error: `Folder not found: ${v.codePath}` }; }
    if (!st.isDirectory()) return { status: 400, code: "not_dir", error: "The code path is not a folder" };
  }
  if (fs.existsSync(path.join(root, v.name))) return { status: 409, code: "exists", error: "A folder with this name already exists" };
  try { createProject(root, templateDir, v.name, v.codePath); }
  catch (e) { return { status: 500, code: e.code || "create_failed", error: e.message }; }
  return { status: 201, name: v.name, codePath: v.codePath };
}
