// API-based agents end to end through the real server, against a fake OpenAI-compatible model server.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const KEY = "FAKE-KEY-integration-9876";
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// ---- fake model server ----
const seen = [], replies = []; let hang = false;
const model = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => b += c);
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    if (u.pathname.endsWith("/models")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "model-a" }] })); }
    seen.push({ auth: req.headers.authorization || null, body: JSON.parse(b) });
    if (hang) return;                                   // never answers: used to test Stop
    const next = replies.shift() || { choices: [{ message: { role: "assistant", content: "default reply" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(next));
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const MODEL_URL = `http://127.0.0.1:${model.address().port}/v1`;
const answer = (content, tool_calls, usage = { prompt_tokens: 20, completion_tokens: 5 }) => ({ choices: [{ message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) } }], usage });
const tc = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
// ---- the app ----
const PORT = 4395; process.env.PORT = String(PORT);
const DATA = tmp("api-data-"), ROOT = tmp("api-root-"), CH = tmp("api-claude-"), CODE = tmp("api-code-");
Object.assign(process.env, { AGENT_APP_DATA: DATA, AGENT_TEAM_ROOT: ROOT, CLAUDE_HOME: CH, AGENT_TEAM_LANG: "en", TEST_AGENT_KEY: KEY });
delete process.env.TEST_MISSING_KEY;
const TPL = path.join(ROOT, "_template"); fs.mkdirSync(path.join(TPL, "DAILY"), { recursive: true });
fs.writeFileSync(path.join(TPL, "CLAUDE.md"), "# {{NAME}}\n"); fs.writeFileSync(path.join(TPL, "CONTEXT.md"), "- **Code path:** {{CODE_PATH}}\n"); fs.writeFileSync(path.join(TPL, "BOARD.md"), "# board\n");
process.env.AGENT_TEMPLATE_DIR = TPL;
fs.mkdirSync(path.join(CODE, "src")); fs.writeFileSync(path.join(CODE, "src", "a.js"), "const mode = 'old';\n");
const { server } = await import("./server.mjs");
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
test.after(() => { server.close(); model.close(); setTimeout(() => process.exit(0), 500); });   // let the reporter print the last result first
const token = fs.readFileSync(path.join(DATA, "token.txt"), "utf8").trim(), auth = { cookie: `at=${token}` };
const call = (method, p, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { host: `127.0.0.1:${PORT}`, ...auth, ...(body ? { "content-type": "application/json" } : {}) } }, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve({ status: res.statusCode, body: d, json: () => JSON.parse(d) })); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 60)); } };
const idle = async (target) => until(async () => { const c = (await call("GET", `/api/products/demo/chat/${target}`)).json(); return c.running ? null : c; });
const agentBody = (id, over = {}, provider = {}) => ({ id, name: id, description: "Test agent", instructions: "You are a careful test agent.", provider: { preset: "custom", baseUrl: MODEL_URL, model: "model-a", keyEnv: "TEST_AGENT_KEY", access: "read-only", ...provider }, ...over });

test("setup: a project with a code folder, then API agents are added through the same endpoint as Claude agents", async () => {
  assert.equal((await call("POST", "/api/products", { name: "demo", codePath: CODE })).status, 201);
  assert.equal((await call("POST", "/api/agents", agentBody("editor", {}, { access: "edit" }))).status, 201);
  assert.equal((await call("POST", "/api/agents", agentBody("reader"))).status, 201);
  assert.equal((await call("POST", "/api/agents", agentBody("nokey", {}, { keyEnv: "TEST_MISSING_KEY" }))).status, 201);
  const list = (await call("GET", "/api/agents")).json().agents;
  assert.deepEqual(list.map((a) => [a.id, a.keySet]), [["editor", true], ["reader", true], ["nokey", false]]);
  assert.ok(!JSON.stringify(list).includes(KEY), "keys are not part of the roster");
  assert.ok(fs.existsSync(path.join(ROOT, "team-agents", "editor.md")), "instructions live in the workspace");
  assert.equal(fs.existsSync(path.join(CH, "agents")), false, "nothing is written to Claude Code's agents folder for an API agent");
  assert.equal((await call("GET", "/api/agents/editor/skills")).status, 404, "Claude skills do not apply to API agents");
});

test("security of the form: bad providers and secret variable names are refused", async () => {
  for (const [provider, code] of [[{ keyEnv: "TELEGRAM_BOT_TOKEN" }, "prov_bad_key_env"], [{ baseUrl: "http://example.com/v1" }, "prov_insecure"], [{ baseUrl: "file:///x" }, "prov_bad_url"], [{ model: "" }, "prov_bad_model"], [{ preset: "nope" }, "prov_bad_preset"]]) {
    const r = await call("POST", "/api/agents", agentBody("bad-one", {}, provider));
    assert.equal(r.status, 400, JSON.stringify(provider)); assert.equal(r.json().code, code);
  }
  assert.equal((await call("POST", "/api/agents", agentBody("no-text", { instructions: "" }))).json().code, "no_instructions");
  assert.equal((await call("POST", "/api/agents", agentBody("editor"))).status, 409, "duplicate id");
});

test("an edit agent reads, edits a file in the code folder and answers; everything is stored with tokens and no key", async () => {
  replies.push(answer("I will fix it.", [tc("t1", "replace_in_file", { path: "code/src/a.js", old_text: "'old'", new_text: "'new'" })]), answer("Done: the mode is now new.", undefined, { prompt_tokens: 60, completion_tokens: 9 }));
  seen.length = 0;
  assert.equal((await call("POST", "/api/products/demo/chat/editor", { text: "change the mode to new" })).status, 202);
  const chat = await until(async () => { const c = (await call("GET", "/api/products/demo/chat/editor")).json(); return !c.running && c.entries.some((e) => e.ev?.kind === "result") ? c : null; });
  assert.equal(fs.readFileSync(path.join(CODE, "src", "a.js"), "utf8"), "const mode = 'new';\n");
  const kinds = chat.entries.map((e) => (e.role === "user" ? "user" : e.ev.kind));
  assert.deepEqual(kinds, ["user", "text", "tool", "text", "result"]);
  const result = chat.entries.at(-1).ev;
  assert.deepEqual(result.tokens, { input: 80, cacheCreate: 0, cacheRead: 0, output: 14 }); assert.equal(result.cost, null); assert.equal(result.ok, true);
  assert.equal(seen[0].auth, "Bearer " + KEY);
  assert.ok(seen[0].body.tools.some((t) => t.function.name === "replace_in_file"), "an edit agent is offered the edit tools");
  assert.ok(!JSON.stringify(chat).includes(KEY) && !JSON.stringify(seen[0].body).includes(KEY), "the key is only in the Authorization header");
  assert.ok(!seen[0].body.messages[0].content.includes(CODE), "the model never sees the real code path");
});

test("the next message carries the conversation so far; New conversation forgets it", async () => {
  seen.length = 0;
  await call("POST", "/api/products/demo/chat/editor", { text: "and what did I ask before?" }); await idle("editor");
  assert.deepEqual(seen[0].body.messages.map((m) => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(seen[0].body.messages[1].content, "change the mode to new"); assert.equal(seen[0].body.messages[2].content, "I will fix it.\nDone: the mode is now new.");
  assert.equal((await call("POST", "/api/products/demo/reset/editor")).status, 200);
  seen.length = 0;
  await new Promise((r) => setTimeout(r, 15));
  await call("POST", "/api/products/demo/chat/editor", { text: "fresh start" }); await idle("editor");
  assert.deepEqual(seen[0].body.messages.map((m) => m.role), ["system", "user"], "nothing from before the reset");
});

test("a read-only agent is not offered write tools and cannot change files even if it asks", async () => {
  replies.push(answer("", [tc("w1", "write_file", { path: "code/src/evil.js", content: "x" })]), answer("I could not write, sorry."));
  seen.length = 0;
  await call("POST", "/api/products/demo/chat/reader", { text: "create a file" }); const chat = await idle("reader");
  assert.ok(!seen[0].body.tools.some((t) => /write|replace/.test(t.function.name)));
  assert.ok(!fs.existsSync(path.join(CODE, "src", "evil.js")));
  assert.match(seen[1].body.messages.at(-1).content, /unknown tool|read-only/);
  assert.equal(chat.entries.at(-1).ev.kind, "result");
});

test("a missing API key variable is explained in the chat, and the run ends", async () => {
  await call("POST", "/api/products/demo/chat/nokey", { text: "hello" }); const chat = await idle("nokey");
  const err = chat.entries.find((e) => e.ev?.kind === "error").ev.text;
  assert.match(err, /TEST_MISSING_KEY/); assert.match(err, /not set/);
});

test("Stop ends a run whose model never answers", async () => {
  hang = true;
  await call("POST", "/api/products/demo/chat/reader", { text: "this will hang" });
  await until(async () => (await call("GET", "/api/products/demo/chat/reader")).json().running);
  assert.equal((await call("POST", "/api/products/demo/stop/reader")).json().stopped, true);
  const chat = await idle("reader"); hang = false;
  assert.match(chat.entries.at(-1).ev.text, /Stopped/);
});

test("in the team room an API agent answers when mentioned, tagged with its name", async () => {
  replies.push(answer("Room answer from the reader."));
  await call("POST", "/api/products/demo/chat/room", { text: "@reader what do you think?" });
  const chat = await until(async () => { const c = (await call("GET", "/api/products/demo/chat/room")).json(); return !c.running && c.entries.some((e) => e.ev?.kind === "result") ? c : null; });
  const reply = chat.entries.find((e) => e.ev?.kind === "text");
  assert.equal(reply.agent, "reader"); assert.equal(reply.ev.text, "Room answer from the reader.");
});

test("test connection: lists models, explains a missing key, and rejects bad settings", async () => {
  const ok = (await call("POST", "/api/providers/test", { provider: { preset: "custom", baseUrl: MODEL_URL, model: "model-a", keyEnv: "TEST_AGENT_KEY" } })).json();
  assert.deepEqual([ok.ok, ok.models, ok.modelFound], [true, ["model-a"], true]); assert.ok(!JSON.stringify(ok).includes(KEY));
  const missing = await call("POST", "/api/providers/test", { provider: { preset: "custom", baseUrl: MODEL_URL, model: "m", keyEnv: "TEST_MISSING_KEY" } });
  assert.equal(missing.status, 400); assert.equal(missing.json().code, "prov_no_key"); assert.equal(missing.json().env, "TEST_MISSING_KEY");
  assert.equal((await call("POST", "/api/providers/test", { provider: { preset: "custom", baseUrl: "file:///x", model: "m" } })).json().code, "prov_bad_url");
  const unreachable = await call("POST", "/api/providers/test", { provider: { preset: "local", baseUrl: "http://127.0.0.1:1/v1", model: "m" } });
  assert.equal(unreachable.status, 502); assert.equal(unreachable.json().code, "prov_unreachable");
});

test("removing an API agent deletes its instructions file and nothing else", async () => {
  fs.writeFileSync(path.join(ROOT, "team-agents", "keep-me.txt"), "other file");
  const del = await call("DELETE", "/api/agents/reader");
  assert.equal(del.status, 200);
  assert.ok(!fs.existsSync(path.join(ROOT, "team-agents", "reader.md")) && fs.existsSync(path.join(ROOT, "team-agents", "keep-me.txt")) && fs.existsSync(path.join(ROOT, "team-agents", "editor.md")));
  assert.equal((await call("GET", "/api/products/demo/chat/reader")).status, 404);
});
