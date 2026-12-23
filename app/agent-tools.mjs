// The tools an API-based agent (GPT, Gemini, a local model) may use. There is no shell, no network and no delete:
// only reading, searching and (if the agent was given "edit" access) writing files, and only inside two folders:
//   project/  the project's command-center folder (board, status, daily log)
//   code/     the project's code folder (if one was set)
// The model never sees real paths. Everything is checked here, whatever the model asks for.
import fs from "node:fs";
import path from "node:path";

export const LIMITS = { readBytes: 256 * 1024, readChars: 60000, listEntries: 200, searchMatches: 50, searchFileBytes: 1024 * 1024, writeBytes: 500 * 1024, writesPerRun: 40, writtenBytesPerRun: 2 * 1024 * 1024 };
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", ".next", "target"]);
const SECRET_FILE = /^(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|telegram\.json|token\.txt)$/i;
const NO_WRITE_DIR = new Set([".git", ".claude", ".ssh", ".aws"]);

const inside = (root, p) => { const rel = path.relative(root, p); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };
const realOrNull = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

export function createTools({ projectDir, codeDir = null, writable = false }) {
  const mounts = { project: path.resolve(projectDir), ...(codeDir ? { code: path.resolve(codeDir) } : {}) };
  const realRoots = Object.fromEntries(Object.entries(mounts).map(([k, v]) => [k, realOrNull(v) || v]));
  let writes = 0, written = 0;

  // "code/src/a.js" -> { abs, mount, rel }. Throws a short message the model can read.
  function resolve(p, { forWrite = false } = {}) {
    if (typeof p !== "string" || !p.length || p.length > 400 || p.includes("\0")) throw new Error("invalid path");
    const norm = p.replace(/\\/g, "/").replace(/^\.\//, "");
    const parts = norm.split("/").filter((s) => s !== "" && s !== ".");
    const mount = parts.shift();
    if (!(mount in mounts)) throw new Error(`path must start with ${Object.keys(mounts).map((m) => m + "/").join(" or ")}`);
    if (parts.includes("..")) throw new Error("'..' is not allowed");
    const abs = path.resolve(mounts[mount], ...parts);
    if (!inside(mounts[mount], abs)) throw new Error("outside the project folders");
    // a symlink must not lead out: check the deepest part that exists
    let probe = abs; while (probe !== mounts[mount] && !fs.existsSync(probe)) probe = path.dirname(probe);
    const real = realOrNull(probe);
    if (real && !inside(realRoots[mount], real)) throw new Error("outside the project folders");
    const rel = parts.join("/");
    if (parts.some((s) => SECRET_FILE.test(s))) throw new Error("this file looks like it holds secrets and is not available");
    if (parts.includes(".git") && !forWrite) throw new Error("the .git folder is not available");
    if (forWrite && parts.some((s) => NO_WRITE_DIR.has(s))) throw new Error("this folder cannot be written to");
    return { abs, mount, rel };
  }
  const isText = (buf) => !buf.subarray(0, 8192).includes(0);

  const impl = {
    list_dir({ path: p = "." } = {}) {
      if (p === "." || p === "" || p === "/") return Object.keys(mounts).map((m) => `${m}/  (folder)`).join("\n");
      const r = resolve(p);
      const entries = fs.readdirSync(r.abs, { withFileTypes: true }).filter((e) => !SECRET_FILE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
      const shown = entries.slice(0, LIMITS.listEntries).map((e) => (e.isDirectory() ? e.name + "/" + (SKIP_DIRS.has(e.name) ? "  (not searched)" : "") : e.name));
      return shown.join("\n") + (entries.length > shown.length ? `\n… ${entries.length - shown.length} more` : "") || "(empty)";
    },
    read_file({ path: p, start_line = 1, max_lines = 400 } = {}) {
      const r = resolve(p); const st = fs.statSync(r.abs);
      if (!st.isFile()) throw new Error("not a file");
      if (st.size > LIMITS.readBytes) throw new Error(`file is larger than ${LIMITS.readBytes / 1024} KB; it cannot be read`);
      const buf = fs.readFileSync(r.abs); if (!isText(buf)) throw new Error("binary file");
      const lines = buf.toString("utf8").split(/\r?\n/);
      const from = Math.max(1, Math.floor(Number(start_line)) || 1), count = Math.min(2000, Math.max(1, Math.floor(Number(max_lines)) || 400));
      let out = lines.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}: ${l}`).join("\n");
      if (out.length > LIMITS.readChars) out = out.slice(0, LIMITS.readChars) + "\n… (cut)";
      return out + (from - 1 + count < lines.length ? `\n… ${lines.length - (from - 1 + count)} more lines (use start_line)` : "");
    },
    search_files({ query, path: p = "." } = {}) {
      if (typeof query !== "string" || query.length < 2 || query.length > 200) throw new Error("query must be 2-200 characters");
      const q = query.toLowerCase(), hits = [];
      const scanFile = (abs, label) => {
        let st; try { st = fs.statSync(abs); } catch { return; }
        if (!st.isFile() || st.size > LIMITS.searchFileBytes) return;
        let buf; try { buf = fs.readFileSync(abs); } catch { return; }
        if (!isText(buf)) return;
        buf.toString("utf8").split(/\r?\n/).forEach((line, i) => { if (hits.length < LIMITS.searchMatches && line.toLowerCase().includes(q)) hits.push(`${label}:${i + 1}: ${line.trim().slice(0, 200)}`); });
      };
      const walk = (dir, label) => {
        let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (hits.length >= LIMITS.searchMatches) return;
          if (SECRET_FILE.test(e.name) || e.isSymbolicLink()) continue;
          const abs = path.join(dir, e.name), lab = label + "/" + e.name;
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(abs, lab); } else scanFile(abs, lab);
        }
      };
      const targets = p === "." || p === "" ? Object.keys(mounts).map((m) => ({ abs: mounts[m], label: m })) : (() => { const r = resolve(p); return [{ abs: r.abs, label: r.mount + (r.rel ? "/" + r.rel : "") }]; })();
      for (const tg of targets) { if (fs.statSync(tg.abs).isDirectory()) walk(tg.abs, tg.label); else scanFile(tg.abs, tg.label); }
      return hits.length ? hits.join("\n") + (hits.length >= LIMITS.searchMatches ? "\n… (more matches not shown)" : "") : "no matches";
    },
    write_file({ path: p, content } = {}) {
      if (!writable) throw new Error("this agent has read-only access");
      if (typeof content !== "string") throw new Error("content must be text");
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > LIMITS.writeBytes) throw new Error(`content is larger than ${LIMITS.writeBytes / 1024} KB`);
      if (writes >= LIMITS.writesPerRun || written + bytes > LIMITS.writtenBytesPerRun) throw new Error("write limit for this run reached");
      const r = resolve(p, { forWrite: true });
      if (fs.existsSync(r.abs) && !fs.statSync(r.abs).isFile()) throw new Error("not a file");
      fs.mkdirSync(path.dirname(r.abs), { recursive: true });
      // creating folders may have gone through a symlink: check again where the file will really land
      const real = realOrNull(path.dirname(r.abs)); if (!real || !inside(realRoots[r.mount], real)) throw new Error("outside the project folders");
      fs.writeFileSync(r.abs, content); writes++; written += bytes;
      return `wrote ${bytes} bytes to ${r.mount}/${r.rel}`;
    },
    replace_in_file({ path: p, old_text, new_text } = {}) {
      if (!writable) throw new Error("this agent has read-only access");
      if (typeof old_text !== "string" || !old_text.length || typeof new_text !== "string") throw new Error("old_text and new_text are required");
      if (writes >= LIMITS.writesPerRun) throw new Error("write limit for this run reached");
      const r = resolve(p, { forWrite: true });
      const st = fs.statSync(r.abs); if (!st.isFile() || st.size > LIMITS.readBytes) throw new Error("cannot edit this file");
      const buf = fs.readFileSync(r.abs); if (!isText(buf)) throw new Error("binary file");
      const text = buf.toString("utf8"), n = text.split(old_text).length - 1;
      if (n === 0) throw new Error("old_text was not found");
      if (n > 1) throw new Error(`old_text matches ${n} places; include more surrounding text so it is unique`);
      const next = text.replace(old_text, () => new_text), bytes = Buffer.byteLength(next, "utf8");
      if (bytes > LIMITS.writeBytes || written + bytes > LIMITS.writtenBytesPerRun) throw new Error("write limit for this run reached");
      fs.writeFileSync(r.abs, next); writes++; written += bytes;
      return `edited ${r.mount}/${r.rel}`;
    },
  };

  const fn = (name, description, properties, required) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
  const S = (description) => ({ type: "string", description });
  const defs = [
    fn("list_dir", "List a folder. Use '.' to see the available folders.", { path: S("e.g. code/src or project") }, []),
    fn("read_file", "Read a text file, with line numbers.", { path: S("e.g. code/src/app.js"), start_line: { type: "integer" }, max_lines: { type: "integer" } }, ["path"]),
    fn("search_files", "Search text files for a case-insensitive phrase.", { query: S("2-200 characters"), path: S("optional folder, default: everything") }, ["query"]),
    ...(writable ? [
      fn("write_file", "Create or overwrite a text file.", { path: S("e.g. project/notes.md"), content: S("the whole new file content") }, ["path", "content"]),
      fn("replace_in_file", "Replace one exact piece of text in a file. It must match exactly once.", { path: S("file path"), old_text: S("exact text to replace"), new_text: S("replacement") }, ["path", "old_text", "new_text"]),
    ] : []),
  ];
  const names = new Set(defs.map((d) => d.function.name));

  // Runs one tool call; always returns { text, detail } and never throws: problems go back to the model as text.
  function execute(name, args) {
    const detail = name + (args && typeof args.path === "string" ? " " + args.path.slice(0, 120) : args && typeof args.query === "string" ? " " + JSON.stringify(args.query.slice(0, 60)) : "");
    if (!names.has(name)) return { text: `ERROR: unknown tool ${String(name).slice(0, 40)}`, detail };
    try { return { text: String(impl[name](args && typeof args === "object" ? args : {})), detail }; }
    catch (e) {
      // our own errors are plain messages; system errors are mapped so no real path ever reaches the model
      const sys = { ENOENT: "not found", ENOTDIR: "not a folder", EISDIR: "is a folder, not a file", EACCES: "not allowed", EPERM: "not allowed" };
      return { text: "ERROR: " + (e && e.code ? sys[e.code] || "failed" : e && e.message ? e.message : "failed"), detail };
    }
  }
  return { defs, execute, mounts: Object.keys(mounts) };
}
