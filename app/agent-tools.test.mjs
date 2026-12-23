import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTools, LIMITS } from "./agent-tools.mjs";

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tools-")), project = path.join(base, "proj"), code = path.join(base, "code"), outside = path.join(base, "outside");
  for (const d of [project, code, outside, path.join(code, "src"), path.join(code, "node_modules", "pkg"), path.join(code, ".git")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(project, "BOARD.md"), "# Board\n| T-1 | task |");
  fs.writeFileSync(path.join(code, "src", "app.js"), "const a = 1;\nconst needle = 2;\nconst b = 3;\n");
  fs.writeFileSync(path.join(code, ".env"), "SECRET=abc"); fs.writeFileSync(path.join(code, "id_rsa"), "KEY"); fs.writeFileSync(path.join(code, "cert.pem"), "PEM");
  fs.writeFileSync(path.join(code, ".git", "config"), "[core]"); fs.writeFileSync(path.join(code, "node_modules", "pkg", "i.js"), "needle");
  fs.writeFileSync(path.join(code, "bin.dat"), Buffer.from([1, 2, 0, 3])); fs.writeFileSync(path.join(outside, "secret.txt"), "TOP SECRET");
  return { base, project, code, outside };
}
const run = (t, name, args) => t.execute(name, args).text;

test("read-only agents are not even offered the write tools; edit agents are", () => {
  const f = fixture();
  assert.deepEqual(createTools({ projectDir: f.project, codeDir: f.code }).defs.map((d) => d.function.name), ["list_dir", "read_file", "search_files"]);
  assert.deepEqual(createTools({ projectDir: f.project, codeDir: f.code, writable: true }).defs.map((d) => d.function.name), ["list_dir", "read_file", "search_files", "write_file", "replace_in_file"]);
  assert.match(run(createTools({ projectDir: f.project, codeDir: f.code }), "write_file", { path: "code/x.txt", content: "x" }), /ERROR: this agent has read-only access|unknown tool/);
  assert.ok(!fs.existsSync(path.join(f.code, "x.txt")));
});

test("only project/ and code/ exist; the model never sees real paths", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code });
  assert.equal(run(t, "list_dir", { path: "." }), "project/  (folder)\ncode/  (folder)");
  assert.equal(createTools({ projectDir: f.project }).mounts.join(), "project", "no code folder, no code/ mount");
  assert.match(run(t, "list_dir", { path: "code" }), /src\//);
  assert.ok(!run(t, "list_dir", { path: "code" }).includes(f.base));
  assert.equal(run(t, "read_file", { path: "project/BOARD.md" }).split("\n")[0], "1: # Board");
  assert.match(run(t, "read_file", { path: "code/src/app.js", start_line: 2, max_lines: 1 }), /^2: const needle = 2;/);
});

test("path escapes of every kind are refused", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code, writable: true });
  const bad = ["../outside/secret.txt", "code/../../outside/secret.txt", "code/src/../../../outside/secret.txt", f.outside + "/secret.txt", "/etc/passwd", "C:\\Windows\\win.ini", "\\\\server\\share\\x", "code/..\\..\\outside\\secret.txt", "other/x", "code/\0evil", "x".repeat(500)];
  for (const p of bad) {
    for (const [tool, args] of [["read_file", { path: p }], ["list_dir", { path: p }], ["write_file", { path: p, content: "pwned" }], ["replace_in_file", { path: p, old_text: "a", new_text: "b" }], ["search_files", { query: "SECRET", path: p }]])
      assert.match(run(t, tool, args), /^ERROR:/, `${tool} ${JSON.stringify(p).slice(0, 40)}`);
  }
  assert.equal(fs.readFileSync(path.join(f.outside, "secret.txt"), "utf8"), "TOP SECRET");
  assert.ok(!fs.existsSync(path.join(f.base, "pwned")) && !fs.existsSync("/etc/pwned"));
});

test("a symlink that leads out of the project is refused (where the OS allows creating one)", (tc) => {
  const f = fixture();
  try { fs.symlinkSync(f.outside, path.join(f.code, "link"), "junction"); } catch { return tc.skip("cannot create symlinks here"); }
  const t = createTools({ projectDir: f.project, codeDir: f.code, writable: true });
  assert.match(run(t, "read_file", { path: "code/link/secret.txt" }), /^ERROR: outside the project folders/);
  assert.match(run(t, "write_file", { path: "code/link/new.txt", content: "x" }), /^ERROR/);
  assert.ok(!fs.existsSync(path.join(f.outside, "new.txt")));
  assert.ok(!/TOP SECRET/.test(run(t, "search_files", { query: "TOP SECRET" })), "search does not follow it either");
});

test("files that look like secrets are never read, listed, searched or written", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code, writable: true });
  for (const p of ["code/.env", "code/id_rsa", "code/cert.pem"]) { assert.match(run(t, "read_file", { path: p }), /secrets/); assert.match(run(t, "write_file", { path: p, content: "x" }), /secrets/); }
  assert.ok(!/\.env|id_rsa|cert\.pem/.test(run(t, "list_dir", { path: "code" })), "not even listed");
  assert.equal(run(t, "search_files", { query: "SECRET=abc" }), "no matches");
  assert.match(run(t, "read_file", { path: "code/.git/config" }), /\.git folder is not available/);
  assert.match(run(t, "write_file", { path: "code/.git/hooks/pre-commit", content: "x" }), /cannot be written/);
  assert.match(run(t, "write_file", { path: "code/.claude/settings.json", content: "{}" }), /cannot be written/);
  assert.equal(fs.readFileSync(path.join(f.code, ".env"), "utf8"), "SECRET=abc");
});

test("search: finds text, skips dependencies, binaries and secrets; read refuses binaries and big files", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code });
  assert.equal(run(t, "search_files", { query: "NEEDLE" }), "code/src/app.js:2: const needle = 2;");
  assert.equal(run(t, "search_files", { query: "needle", path: "code/src" }), "code/src/app.js:2: const needle = 2;");
  assert.equal(run(t, "search_files", { query: "nothing-like-this" }), "no matches");
  assert.match(run(t, "search_files", { query: "a" }), /^ERROR: query must be/);
  assert.match(run(t, "read_file", { path: "code/bin.dat" }), /binary file/);
  fs.writeFileSync(path.join(f.code, "big.txt"), "x".repeat(LIMITS.readBytes + 1));
  assert.match(run(t, "read_file", { path: "code/big.txt" }), /larger than/);
  assert.match(run(t, "read_file", { path: "code/missing.txt" }), /^ERROR: not found$/, "system errors are mapped, not leaked");
  assert.match(run(t, "list_dir", { path: "project/BOARD.md" }), /^ERROR: not a folder$/);
});

test("writing: creates and edits inside the project, replace must match exactly once, limits apply", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code, writable: true });
  assert.match(run(t, "write_file", { path: "project/notes/today.md", content: "hello" }), /^wrote 5 bytes to project\/notes\/today\.md/);
  assert.equal(fs.readFileSync(path.join(f.project, "notes", "today.md"), "utf8"), "hello");
  assert.match(run(t, "replace_in_file", { path: "code/src/app.js", old_text: "needle = 2", new_text: "needle = 99" }), /^edited code\/src\/app\.js/);
  assert.match(fs.readFileSync(path.join(f.code, "src", "app.js"), "utf8"), /needle = 99/);
  assert.match(run(t, "replace_in_file", { path: "code/src/app.js", old_text: "const", new_text: "let" }), /matches 3 places/);
  assert.match(run(t, "replace_in_file", { path: "code/src/app.js", old_text: "absent", new_text: "x" }), /not found/);
  assert.match(run(t, "write_file", { path: "code/big.txt", content: "x".repeat(LIMITS.writeBytes + 1) }), /larger than/);
  assert.match(run(t, "write_file", { path: "code/x.txt", content: 5 }), /must be text/);
  const t2 = createTools({ projectDir: f.project, codeDir: f.code, writable: true });
  let last; for (let i = 0; i <= LIMITS.writesPerRun; i++) last = run(t2, "write_file", { path: `project/f${i}.txt`, content: "x" });
  assert.match(last, /write limit/);
  assert.ok(fs.existsSync(path.join(f.project, `f${LIMITS.writesPerRun - 1}.txt`)) && !fs.existsSync(path.join(f.project, `f${LIMITS.writesPerRun}.txt`)));
});

test("unknown tools and junk arguments never throw", () => {
  const f = fixture(), t = createTools({ projectDir: f.project, codeDir: f.code });
  assert.match(run(t, "run_command", { cmd: "rm -rf /" }), /^ERROR: unknown tool/);
  assert.match(run(t, "delete_file", { path: "project/BOARD.md" }), /^ERROR: unknown tool/);
  for (const args of [null, undefined, "string", 5, [], { path: 5 }, { path: {} }]) assert.match(run(t, "read_file", args), /^ERROR/);
  assert.ok(fs.existsSync(path.join(f.project, "BOARD.md")), "there is no way to delete");
});
