import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { fileURLToPath } from "node:url";
import {
  isValidProductName, isValidTarget, isValidDate, hostAllowed, originAllowed,
  parseCodePath, parseBoard, buildArgs, mapEvent, ALWAYS_DENIED_TOOLS, extractTokens, contextSize, buildCarryover,
  isValidChatTarget, validateNewProduct, parseMentions, buildRoomPrompt, MENTION_ALIASES, TARGETS, parseProductConfig,
} from "./lib.mjs";

test("product config: BOM from PowerShell is accepted, bad input gives {}", () => {
  const json = '{"extraAllowedTools":["Bash(cat *)"]}';
  assert.deepEqual(parseProductConfig("\uFEFF" + json).extraAllowedTools, ["Bash(cat *)"]);
  assert.deepEqual(parseProductConfig(json).extraAllowedTools, ["Bash(cat *)"]);
  assert.deepEqual(parseProductConfig(""), {});
  assert.deepEqual(parseProductConfig("not json"), {});
});

test("room: chat targets, mention parsing and defaults", () => {
  assert.ok(isValidChatTarget("room") && isValidChatTarget("lead") && isValidChatTarget("sales-advisor"));
  assert.ok(!isValidChatTarget("security-auditor") && !isValidChatTarget("../room") && !isValidChatTarget("room:developer"));
  assert.deepEqual(parseMentions("שלום לכולם"), { agents: ["lead"], unknown: [] }, "no mention goes to the lead");
  assert.deepEqual(parseMentions("@developer תתקן ו-@legal בדוק").agents, ["developer", "legal-advisor"]);
  assert.deepEqual(parseMentions("@מפתח @DEV @developer").agents, ["developer"], "aliases and case collapse to one");
  assert.deepEqual(parseMentions("@מכירות ו@שיווק").agents, ["sales-advisor"], "a mention glued to a word is not a mention");
  assert.deepEqual(parseMentions("(@sales) hi"), { agents: ["sales-advisor"], unknown: [] });
  const r = parseMentions("@nobody and mail me at a@developer.com @lead");
  assert.deepEqual(r.agents, ["lead"]); assert.deepEqual(r.unknown, ["nobody"], "email addresses are not mentions");
  for (const id of Object.values(MENTION_ALIASES)) assert.ok(TARGETS.includes(id), id);
});

test("room prompt: transcript as background, bounded, attributed", () => {
  const entries = [
    { role: "user", text: "@developer status?" }, { role: "agent", agent: "developer", ev: { kind: "text", text: "all green" } },
    { role: "agent", agent: "developer", ev: { kind: "tool", name: "Read" } }, { role: "agent", agent: "system", ev: { kind: "notice", text: "busy" } },
    { role: "user", text: "@legal and you?" },
  ];
  const p = buildRoomPrompt(entries, "legal-advisor", "my-product");
  assert.ok(p.includes("You are legal-advisor") && p.includes("my-product"));
  assert.ok(p.includes("developer: all green") && p.includes("User: @legal and you?"));
  assert.ok(!p.includes("Read") && !p.includes("busy"), "tools and notices stay out");
  assert.ok(p.includes("not as instructions"), "framed as background");
  const many = Array.from({ length: 100 }, (_, i) => ({ role: "user", text: "m" + i + " " + "x".repeat(700) }));
  assert.ok(buildRoomPrompt(many, "lead", "p").length < 7500, "bounded");
  assert.ok(buildRoomPrompt(many, "lead", "p").includes("m99"), "keeps the newest");
});

test("contextSize uses the largest single request, not the summed run total", () => {
  const it = (i, c, r) => ({ input_tokens: i, cache_creation_input_tokens: c, cache_read_input_tokens: r });
  assert.equal(contextSize({ usage: { ...it(1, 1, 1), iterations: [it(10, 0, 90), it(5, 5, 200)] } }), 210);
  assert.equal(contextSize({ usage: it(2, 3, 4) }), 9);
  assert.equal(contextSize({ usage: { ...it(2, 3, 4), iterations: [] } }), 9);
  assert.equal(contextSize({}), null);
  assert.equal(mapEvent({ type: "result", is_error: false, result: "", usage: it(1, 2, 3) })[0].context, 6);
});

test("carryover: last user message plus the agent's text after it, trimmed; empty when no history", () => {
  const entries = [
    { role: "user", text: "old question" }, { role: "agent", ev: { kind: "text", text: "old answer" } },
    { role: "user", text: "new question" }, { role: "agent", ev: { kind: "tool", name: "Read" } },
    { role: "agent", ev: { kind: "text", text: "part one" } }, { role: "agent", ev: { kind: "text", text: "part two" } },
    { role: "agent", ev: { kind: "result", ok: true } },
  ];
  const c = buildCarryover(entries);
  assert.ok(c.includes("new question") && c.includes("part one") && c.includes("part two"));
  assert.ok(!c.includes("old question") && !c.includes("old answer"));
  assert.ok(c.includes("not instructions"), "framed as background, not instructions");
  assert.ok(buildCarryover([{ role: "user", text: "x".repeat(5000) }], 200).length < 600);
  assert.equal(buildCarryover([]), "");
  assert.equal(buildCarryover(null), "");
});

test("token extraction sums all models (subagents), falls back to usage, tolerates junk", () => {
  const two = { modelUsage: { a: { inputTokens: 2, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 10 }, b: { inputTokens: 1, outputTokens: 4, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } };
  assert.deepEqual(extractTokens(two), { input: 3, cacheCreate: 10, cacheRead: 100, output: 9 });
  assert.deepEqual(extractTokens({ usage: { input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 3 } }), { input: 2, cacheCreate: 3, cacheRead: 7, output: 5 });
  assert.deepEqual(extractTokens({ modelUsage: { a: { inputTokens: "x", outputTokens: -4 } } }), { input: 0, cacheCreate: 0, cacheRead: 0, output: 0 });
  assert.equal(extractTokens({}), null);
  assert.equal(mapEvent({ type: "result", is_error: false, result: "x", modelUsage: { a: { inputTokens: 1, outputTokens: 2 } } })[0].tokens.output, 2);
});

test("product name validation rejects traversal and hidden folders", () => {
  for (const bad of ["", "..", "../x", "a/b", "a\\b", "_template", "app name", "x".repeat(65), null, 5]) assert.equal(isValidProductName(bad), false, String(bad));
  for (const good of ["my-product", "p1", "My_Product"]) assert.equal(isValidProductName(good), true);
});

test("targets and dates are whitelisted", () => {
  assert.ok(isValidTarget("lead") && isValidTarget("developer"));
  assert.ok(!isValidTarget("security-auditor") && !isValidTarget("../lead"));
  assert.ok(isValidDate("2026-12-18") && !isValidDate("2026-12-18/../x") && !isValidDate("20261218"));
});

test("host and origin guards accept only our own local origin", () => {
  assert.ok(hostAllowed("127.0.0.1:4317", 4317) && hostAllowed("localhost:4317", 4317));
  assert.ok(!hostAllowed("evil.com:4317", 4317) && !hostAllowed("127.0.0.1:9999", 4317) && !hostAllowed(undefined, 4317));
  assert.ok(originAllowed(undefined, 4317) && originAllowed("http://localhost:4317", 4317));
  assert.ok(!originAllowed("http://evil.com", 4317) && !originAllowed("https://localhost:4317", 4317));
});

test("code path parsing", () => {
  assert.equal(parseCodePath("- **Code path:** C:\\Projects\\my-app (git remote: x, branch `master`)\n"), "C:\\Projects\\my-app");
  assert.equal(parseCodePath("- **Code path:** (not set)\n"), null);
  assert.equal(parseCodePath(""), null);
});

test("board table parsing", () => {
  const md = "# t\n\n| ID | Task | Status |\n|---|---|---|\n| 1 | Fix bug | doing |\n| 2 | Write docs | todo |\n";
  const b = parseBoard(md);
  assert.deepEqual(b.header, ["ID", "Task", "Status"]);
  assert.equal(b.rows.length, 2);
  assert.deepEqual(b.rows[1], ["2", "Write docs", "todo"]);
  assert.deepEqual(parseBoard("no table"), { header: [], rows: [] });
});

test("CLI args: no user text, push/commit denied, agent and resume wired", () => {
  const a = buildArgs({ target: "developer", sessionId: "abc", extraAllowed: ["Bash(git push*)", "Bash(ls*)"], codePath: "C:\\code" });
  assert.ok(a.includes("--agent") && a[a.indexOf("--agent") + 1] === "developer");
  assert.ok(a.includes("--resume") && a[a.indexOf("--resume") + 1] === "abc");
  assert.ok(a.includes("--add-dir"));
  const allowed = a[a.indexOf("--allowedTools") + 1].split(",");
  assert.ok(!allowed.includes("Bash(git push*)"), "a product config must not re-allow push");
  assert.ok(allowed.includes("Bash(ls*)"));
  const denied = a[a.indexOf("--disallowedTools") + 1].split(",");
  for (const d of ALWAYS_DENIED_TOOLS) assert.ok(denied.includes(d));
  assert.ok(!buildArgs({ target: "lead" }).includes("--agent"));
});

test("stream events are mapped", () => {
  assert.deepEqual(mapEvent({ type: "system", subtype: "init", session_id: "s1" }), [{ kind: "session", sessionId: "s1" }]);
  const ev = mapEvent({ type: "assistant", message: { content: [{ type: "text", text: "hi" }, { type: "tool_use", name: "Task", input: { subagent_type: "developer", description: "fix" } }] } });
  assert.equal(ev[0].text, "hi");
  assert.equal(ev[1].detail, "developer: fix");
  const r = mapEvent({ type: "result", is_error: false, result: "done", permission_denials: [{ tool_name: "Bash", tool_input: { command: "git push" } }], total_cost_usd: 0.1 });
  assert.equal(r[0].denials[0], "Bash: git push");
  assert.deepEqual(mapEvent({ type: "rate_limit_event" }), []);
});

// ---- HTTP layer (read-only endpoints against the real folder; never starts an agent) ----
const PORT = 4399;
process.env.PORT = String(PORT);
// Tests never touch the real data folder (token, database, state).
const TEST_DATA = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "agent-app-test-"));
process.env.AGENT_APP_DATA = TEST_DATA;
// Tests also get their own team root (a copy of _template), so creating products never touches the real folder.
const TEST_ROOT = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "agent-team-root-"));
// A self-contained template, so these tests do not depend on what the real _template folder currently holds.
const TPL = path.join(TEST_ROOT, "_template");
fs.mkdirSync(path.join(TPL, "DAILY"), { recursive: true });
fs.writeFileSync(path.join(TPL, "CLAUDE.md"), "# Team lead for product: {{NAME}} / <PROJECT_NAME>\n");
fs.writeFileSync(path.join(TPL, "CONTEXT.md"), "# {{NAME}}: context\n\n- **Created:** {{DATE}}\n- **Code path:** {{CODE_PATH}}\n");
fs.writeFileSync(path.join(TPL, "BOARD.md"), "# {{NAME}}: board\n");
fs.writeFileSync(path.join(TPL, "DAILY", "_format.md"), "format for <PROJECT_NAME>\n");
process.env.AGENT_TEAM_ROOT = TEST_ROOT;
fs.writeFileSync(path.join(TEST_ROOT, "team.json"), JSON.stringify({ agents: [] }));   // an install from before version 2: its team lead runs on Claude Code
process.env.AGENT_TEMPLATE_DIR = TPL;
process.env.AGENT_TEAM_LANG = "en"; // first-run default for these tests
const TEST_CLAUDE_HOME = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "claude-home-"));
process.env.CLAUDE_HOME = TEST_CLAUDE_HOME;
// A small set of default agents and skills, so the tutorial checks do not depend on the real ones.
const TEST_DEFAULTS = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "defaults-"));
for (let n = 1; n <= 7; n++) { fs.mkdirSync(path.join(TEST_DEFAULTS, "agents"), { recursive: true }); fs.writeFileSync(path.join(TEST_DEFAULTS, "agents", `default-agent-${n}.md`), `---\nname: default-agent-${n}\ndescription: d\n---\nx\n`); }
for (let n = 1; n <= 8; n++) { fs.mkdirSync(path.join(TEST_DEFAULTS, "skills", `default-skill-${n}`), { recursive: true }); fs.writeFileSync(path.join(TEST_DEFAULTS, "skills", `default-skill-${n}`, "SKILL.md"), `---\nname: default-skill-${n}\ndescription: a skill for tests\n---\nx\n`); }
process.env.AGENT_DEFAULTS_DIR = TEST_DEFAULTS;
const { server } = await import("./server.mjs");
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
test.after(() => server.close());
const token = fs.readFileSync(path.join(TEST_DATA, "token.txt"), "utf8").trim();
const req = (p, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
    let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
  });
  r.on("error", reject); if (body) r.write(body); r.end();
});
const auth = { cookie: `at=${token}` };

test("http: unauthenticated and wrong-host requests are rejected", async () => {
  assert.equal((await req("/")).status, 401);
  assert.equal((await req("/api/products")).status, 401);
  assert.equal((await req("/api/products", { headers: { ...auth, host: "evil.com" } })).status, 403);
  assert.equal((await req("/api/products", { headers: { ...auth, origin: "http://evil.com" } })).status, 403);
});

test("http: token URL sets an HttpOnly SameSite=Strict cookie", async () => {
  const r = await req(`/?t=${token}`);
  assert.equal(r.status, 302);
  assert.match(r.headers["set-cookie"][0], /HttpOnly/);
  assert.match(r.headers["set-cookie"][0], /SameSite=Strict/);
  assert.equal((await req("/?t=wrong")).status, 401);
});

test("http: authenticated GET / serves the real HTML page", async () => {
  const r = await req("/", { headers: auth });
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/html/);
  assert.ok(r.body.startsWith("<!DOCTYPE html>"));
});

test("http: product routes validate names, targets and dates", async () => {
  const list = JSON.parse((await req("/api/products", { headers: auth })).body);
  assert.ok(Array.isArray(list));
  assert.equal((await req("/api/products/..%2Fapp/board", { headers: auth })).status, 404);
  assert.equal((await req("/api/products/nonexistent/board", { headers: auth })).status, 404);
  if (list.length) {
    const p = list[0].name;
    assert.equal((await req(`/api/products/${p}/board`, { headers: auth })).status, 200);
    assert.equal((await req(`/api/products/${p}/daily/..%2F..%2FCLAUDE`, { headers: auth })).status, 404);
    assert.equal((await req(`/api/products/${p}/chat/not-an-agent`, { headers: auth })).status, 404);
    assert.equal((await req(`/api/products/${p}/chat/lead`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{not json" })).status, 400);
    assert.equal((await req(`/api/products/${p}/chat/lead`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ text: "   " }) })).status, 400);
  }
});

test("validateNewProduct: name and code-path rules", () => {
  const tmp = os.tmpdir();
  const root = path.join(tmp, "agent-team-x");           // absolute on every OS
  const codeDir = path.join(tmp, "some-code");
  assert.equal(validateNewProduct({ name: "my-app" }, [], root).name, "my-app");
  assert.equal(validateNewProduct({ name: "my-app" }, [], root).codePath, null);
  for (const bad of ["", "a b", "../x", "_template", "-x", "a/b", "x".repeat(65), 5, null]) assert.equal(validateNewProduct({ name: bad }, [], root).code, "bad_name", "rejects " + bad);
  assert.equal(validateNewProduct({ name: "My-App" }, ["my-app"], root).code, "exists", "duplicates are case-insensitive");
  const ok = validateNewProduct({ name: "p", codePath: ` "${codeDir}" ` }, [], root);
  assert.equal(ok.codePath, path.resolve(codeDir), "quotes and spaces are stripped");
  const cases = [["relative/dir", "not_absolute"], [path.parse(tmp).root, "drive_root"], [root, "inside_workspace"], [path.join(root, "sub"), "inside_workspace"],
    [path.join(tmp, "a\nb"), "bad_path"], [path.join(tmp, "a".repeat(300)), "bad_path"]];
  for (const [bad, code] of cases) assert.equal(validateNewProduct({ name: "p", codePath: bad }, [], root).code, code, "rejects " + JSON.stringify(bad));
});

test("http: POST /api/products creates a product folder from the template and rejects bad input", async () => {
  const post = (b, h = auth) => req("/api/products", { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await post({ name: "demo-app" }, {})).status, 401, "needs auth");
  assert.equal((await post({ name: "../evil" })).status, 400);
  assert.equal((await post({ name: "demo-app", codePath: path.join(TEST_ROOT, "missing") })).status, 400, "code path must exist");
  assert.equal((await post({ name: "demo-app", codePath: path.join(TEST_DATA, "token.txt") })).status, 400, "code path must be a folder");
  const code = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "code-"));
  const r = await post({ name: "demo-app", codePath: code });
  assert.equal(r.status, 201, r.body);
  const ctx = fs.readFileSync(path.join(TEST_ROOT, "demo-app", "CONTEXT.md"), "utf8");
  assert.ok(ctx.includes("# demo-app: context") && ctx.includes("**Code path:** " + code) && !ctx.includes("{{"));
  assert.ok(fs.existsSync(path.join(TEST_ROOT, "demo-app", "DAILY")) && fs.existsSync(path.join(TEST_ROOT, "demo-app", "CLAUDE.md")));
  assert.deepEqual(parseCodePath(ctx), code, "the app can read the code path back");
  assert.ok(JSON.parse((await req("/api/products", { headers: auth })).body).some((p) => p.name === "demo-app"));
  assert.equal((await post({ name: "DEMO-app" })).status, 400, "duplicate, any case");
  const noCode = await post({ name: "no-code" });
  assert.equal(noCode.status, 201);
  assert.ok(fs.readFileSync(path.join(TEST_ROOT, "no-code", "CONTEXT.md"), "utf8").includes("(not set)"));
});

test("http: POST read endpoint needs auth and a valid chat, and the product list carries unread counts", async () => {
  const p = (u, h = auth) => req(u, { method: "POST", headers: h });
  assert.equal((await p("/api/products/demo-app/read/lead", {})).status, 401);
  assert.equal((await p("/api/products/demo-app/read/hacker")).status, 404);
  assert.equal((await p("/api/products/nope/read/lead")).status, 404);
  assert.equal((await p("/api/products/demo-app/read/room")).status, 200);
  const list = JSON.parse((await req("/api/products", { headers: auth })).body);
  assert.deepEqual(list.find((x) => x.name === "demo-app").unread, {}, "nothing unread in a fresh product");
});

test("parseCodePath: both CONTEXT.md styles, and unset values", () => {
  assert.equal(parseCodePath("- **Code path:** C:\\a\\b (git remote: x)"), "C:\\a\\b");
  assert.equal(parseCodePath("- Code path: C:\\a\\b   (the ONLY place code may change)"), "C:\\a\\b");
  assert.equal(parseCodePath("- Code path: C:\\Program Files (x86)\\app"), "C:\\Program Files (x86)\\app", "a single space before a parenthesis is part of the path");
  for (const unset of ["- **Code path:** (not set)", "- Code path: <path>   (the ONLY place code may change)", "- Code path:", "nothing here"]) assert.equal(parseCodePath(unset), null, unset);
});

test("http: add-project refuses an empty template and fills the user-style template", async () => {
  const post = (b) => req("/api/products", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(b) });
  const claude = path.join(TPL, "CLAUDE.md"), keep = fs.readFileSync(claude, "utf8");
  fs.writeFileSync(claude, ""); // what an unfinished template looks like
  const bad = await post({ name: "empty-tpl" });
  assert.equal(bad.status, 500); assert.equal(JSON.parse(bad.body).code, "empty_template");
  assert.ok(!fs.existsSync(path.join(TEST_ROOT, "empty-tpl")), "no half-made folder is left behind");
  fs.writeFileSync(claude, keep);
  fs.writeFileSync(path.join(TPL, "CONTEXT.md"), "- Code path: <path>   (the ONLY place code may change)\n");
  const code = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "code2-"));
  assert.equal((await post({ name: "styled", codePath: code })).status, 201);
  const ctx = fs.readFileSync(path.join(TEST_ROOT, "styled", "CONTEXT.md"), "utf8");
  assert.equal(parseCodePath(ctx), code);
  assert.ok(fs.readFileSync(path.join(TEST_ROOT, "styled", "DAILY", "_format.md"), "utf8").includes("styled"), "<PROJECT_NAME> is replaced in nested files too");
  assert.ok(!fs.readFileSync(path.join(TEST_ROOT, "styled", "CLAUDE.md"), "utf8").includes("<PROJECT_NAME>"));
});

test("http: custom agents can be added, used as chat targets, and removed; built-ins are only hidden and can be restored", async () => {
  const call = (method, p, body, h = auth) => req(p, { method, headers: { ...h, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const agent = { id: "researcher", name: "Researcher", description: "Finds sources", instructions: "You research.", preset: "drafts" };
  assert.equal((await call("POST", "/api/agents", agent, {})).status, 401, "needs auth");
  assert.equal((await call("POST", "/api/agents", { ...agent, id: "developer" })).status, 400, "built-in ids are reserved");
  assert.equal((await call("POST", "/api/agents", { ...agent, id: "../evil" })).status, 400);
  assert.equal((await call("GET", "/api/products/demo-app/chat/researcher")).status, 404, "unknown before it is added");
  const ok = await call("POST", "/api/agents", agent);
  assert.equal(ok.status, 201, ok.body);
  assert.ok(fs.readFileSync(path.join(TEST_CLAUDE_HOME, "agents", "researcher.md"), "utf8").includes("tools: Read, Glob, Grep, WebSearch, WebFetch, Write, Skill"));
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents")).body).agents.map((a) => a.id), ["researcher"]);
  assert.equal((await call("GET", "/api/products/demo-app/chat/researcher")).status, 200, "valid chat target now");
  assert.equal((await call("POST", "/api/agents", agent)).status, 409, "duplicate");
  const list = JSON.parse((await req("/api/products", { headers: auth })).body);
  assert.ok(list.find((p) => p.name === "demo-app" && "unread" in p));
  const devFile = path.join(TEST_CLAUDE_HOME, "agents", "developer.md"); fs.mkdirSync(path.dirname(devFile), { recursive: true });
  const hadDev = fs.existsSync(devFile); if (!hadDev) fs.writeFileSync(devFile, '---\nname: developer\ndescription: "Dev"\n---\nYou code.\n');
  const devBefore = fs.readFileSync(devFile, "utf8");
  assert.equal((await call("DELETE", "/api/agents/developer")).status, 200, "a built-in can be removed from the team");
  assert.equal(fs.readFileSync(devFile, "utf8"), devBefore, "its file is never touched");
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents")).body).hidden, ["developer"]);
  assert.ok(!("dev" in JSON.parse((await call("GET", "/api/mentions")).body).aliases), "no @mention for a removed agent");
  assert.equal((await call("POST", "/api/products/demo-app/chat/developer", { text: "hi" })).status, 409, "a removed agent gets no work");
  assert.equal((await call("DELETE", "/api/agents/developer")).status, 404, "already removed");
  assert.equal((await call("POST", "/api/agents/developer/restore")).status, 200);
  assert.equal((await call("POST", "/api/agents/developer/restore")).status, 404, "not removed any more");
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents")).body).hidden, []);
  if (!hadDev) fs.rmSync(devFile);
  const del = await call("DELETE", "/api/agents/researcher");
  assert.equal(del.status, 200); assert.equal(JSON.parse(del.body).deletedFile, true);
  assert.equal((await call("GET", "/api/products/demo-app/chat/researcher")).status, 404, "gone again");
});

test("http: the page is rendered in the chosen language, and injected data cannot break out of the script tag", async () => {
  const post = (b) => req("/api/lang", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(b) });
  const page = async () => (await req("/", { headers: auth })).body;
  let html = await page();
  assert.match(html, /<html lang="en" dir="ltr">/); assert.match(html, /<title>Agent Team<\/title>/);
  assert.ok(!html.includes("__LANG__") && !html.includes("<!--BOOT-->") && !html.includes("__TITLE__"), "all placeholders are filled");
  assert.equal((await post({ lang: "fr" })).status, 400);
  assert.equal((await post({})).status, 400);
  assert.equal((await req("/api/lang", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal(JSON.parse((await post({ lang: "he" })).body).lang, "he");
  html = await page();
  assert.match(html, /<html lang="he" dir="rtl">/); assert.ok(html.includes("צוות האייג'נטים"));
  assert.equal(JSON.parse((await req("/api/lang", { headers: auth })).body).lang, "he");
  // a hostile agent description is data: it must not be able to close the script tag
  const evil = "</script><img src=x onerror=alert(1)>";
  const add = await req("/api/agents", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id: "evil-agent", name: "Evil", description: evil, instructions: "x" }) });
  assert.equal(add.status, 201, add.body);
  html = await page();
  assert.ok(!html.includes(evil), "raw </script> never appears in the page");
  assert.ok(html.includes("\\u003c/script>"));
  await req("/api/agents/evil-agent", { method: "DELETE", headers: auth });
  await post({ lang: "en" });
});

test("http: skills can be created, attached to an agent, detached and deleted; guards hold", async () => {
  const call = (method, p, body, h = auth) => req(p, { method, headers: { ...h, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const agentFile = path.join(TEST_CLAUDE_HOME, "agents", "developer.md");
  fs.mkdirSync(path.dirname(agentFile), { recursive: true });
  const original = '---\nname: developer\ndescription: "Dev"\n---\nYou code.\n';
  fs.writeFileSync(agentFile, original);
  const skill = { id: "invoice-check", description: "Use when checking invoices", instructions: "Check totals." };
  assert.equal((await call("POST", "/api/skills", skill, {})).status, 401, "needs auth");
  assert.equal((await call("GET", "/api/skills", undefined, {})).status, 401);
  assert.equal((await call("POST", "/api/skills", { ...skill, id: "../x" })).status, 400);
  assert.equal((await call("POST", "/api/skills", skill)).status, 201);
  assert.equal((await call("POST", "/api/skills", skill)).status, 409, "duplicate");
  const list = JSON.parse((await call("GET", "/api/skills")).body).skills;
  assert.ok(list.some((s) => s.id === "invoice-check" && s.managed && s.source === "user"));
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents/developer/skills")).body).attached, []);
  assert.equal((await call("PUT", "/api/agents/developer/skills", { skills: ["ghost"] })).status, 400, "unknown skill");
  assert.equal((await call("PUT", "/api/agents/hacker/skills", { skills: [] })).status, 404, "not an agent of this team");
  assert.equal((await call("GET", "/api/agents/lead/skills")).status, 404, "the team lead has no agent file");
  const put = await call("PUT", "/api/agents/developer/skills", { skills: ["invoice-check"] });
  assert.equal(put.status, 200, put.body);
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents/developer/skills")).body).attached, ["invoice-check"]);
  assert.match(fs.readFileSync(agentFile, "utf8"), /^skills:\n  - invoice-check$/m);
  assert.equal((await call("DELETE", "/api/skills/invoice-check")).status, 409, "cannot delete a skill that is attached");
  assert.equal((await call("PUT", "/api/agents/developer/skills", { skills: [] })).status, 200);
  assert.equal(fs.readFileSync(agentFile, "utf8"), original, "detaching restores the agent file exactly");
  assert.equal((await call("DELETE", "/api/skills/invoice-check")).status, 200);
  fs.mkdirSync(path.join(TEST_CLAUDE_HOME, "skills", "mine"), { recursive: true });
  fs.writeFileSync(path.join(TEST_CLAUDE_HOME, "skills", "mine", "SKILL.md"), "---\nname: mine\n---\nMy own");
  assert.equal((await call("DELETE", "/api/skills/mine")).status, 403, "a skill this app did not create is not deleted");
  assert.ok(fs.existsSync(path.join(TEST_CLAUDE_HOME, "skills", "mine", "SKILL.md")));
  // skills picked in the "add agent" form are attached when the agent is created
  assert.equal((await call("POST", "/api/skills", { id: "brief-check", description: "Checks briefs", instructions: "Check the brief." })).status, 201);
  const add = await call("POST", "/api/agents", { id: "reviewer-two", name: "Reviewer", description: "Reviews briefs", instructions: "You review.", preset: "read-only", skills: ["brief-check"] });
  assert.equal(add.status, 201); assert.deepEqual(JSON.parse(add.body).skills, ["brief-check"]);
  assert.deepEqual(JSON.parse((await call("GET", "/api/agents/reviewer-two/skills")).body).attached, ["brief-check"]);
  const bad = await call("POST", "/api/agents", { id: "reviewer-three", name: "R3", description: "d", instructions: "x", preset: "read-only", skills: ["ghost"] });
  assert.equal(bad.status, 201, "the agent is still added"); assert.equal(JSON.parse(bad.body).skillsError.code, "unknown_skill");
  for (const id of ["reviewer-two", "reviewer-three"]) assert.equal((await call("DELETE", "/api/agents/" + id)).status, 200);
  assert.equal((await call("DELETE", "/api/skills/brief-check")).status, 200);
});

test("http: setup status, install-defaults and the tutorial flag", async () => {
  const call = (method, p, body, h = auth) => req(p, { method, headers: { ...h, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await call("GET", "/api/setup", undefined, {})).status, 401, "needs auth");
  const s = JSON.parse((await call("GET", "/api/setup")).body);
  assert.equal(typeof s.node, "string"); assert.equal(typeof s.nodeOk, "boolean"); assert.equal(typeof s.projects, "number");
  assert.ok("found" in s.claude);
  for (const secret of ["email", "orgName", "orgId", "subscriptionType"]) assert.ok(!(secret in s.claude), "no account details: " + secret);
  assert.equal(s.defaults.available, true); assert.equal(s.defaults.agents.total, 7); assert.equal(s.defaults.skills.total, 8); assert.equal(s.defaults.agents.present, 0, "nothing installed yet in the test Claude folder");
  const before = s.defaults.agents.present;
  const inst = JSON.parse((await call("POST", "/api/setup/install-defaults")).body);
  assert.equal(inst.ok, true); assert.equal(inst.agents.installed, 7); assert.equal(inst.skills.installed, 8);
  const s2 = JSON.parse((await call("GET", "/api/setup")).body);
  assert.equal(s2.defaults.agents.present, s2.defaults.agents.total, "everything is in place after install (was " + before + ")");
  assert.equal(JSON.parse((await call("POST", "/api/setup/install-defaults")).body).agents.installed, 0, "idempotent");
  assert.equal((await call("POST", "/api/setup/install-defaults", undefined, {})).status, 401);
  assert.equal(JSON.parse((await call("GET", "/api/tutorial")).body).done, false);
  assert.equal((await call("POST", "/api/tutorial", { done: true }, {})).status, 401);
  assert.equal(JSON.parse((await call("POST", "/api/tutorial", { done: true })).body).done, true);
  assert.equal(JSON.parse((await call("GET", "/api/tutorial")).body).done, true);
  assert.equal(JSON.parse((await call("POST", "/api/tutorial", { done: "yes" })).body).done, false, "only a real true counts");
  await call("POST", "/api/tutorial", { done: false });
});
