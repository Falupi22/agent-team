import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { runApiAgent, chatOnce, buildApiHistory, buildApiSystem, probeProvider, requestTimeoutMs } from "./provider-run.mjs";
import { createTools } from "./agent-tools.mjs";

const KEY = "FAKE-KEY-test-123";
// A fake OpenAI-compatible server: each POST /chat/completions takes the next scripted reply.
async function fake(script) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => b += c);
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      seen.push({ url: u.pathname, auth: req.headers.authorization || null, body: b ? JSON.parse(b) : null });
      if (u.pathname.endsWith("/models") && script.models) return script.models(res);
      const next = script.replies.shift();
      if (!next) { res.writeHead(500); return res.end("script exhausted"); }
      if (typeof next === "function") return next(res);
      res.writeHead(next.status || 200, { "content-type": "application/json" }); res.end(typeof next.raw === "string" ? next.raw : JSON.stringify(next.json));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${srv.address().port}/v1`, close: () => srv.close() };
}
const reply = (message, usage = { prompt_tokens: 10, completion_tokens: 5 }) => ({ json: { choices: [{ message }], usage } });
const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });
const proj = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "run-")); fs.writeFileSync(path.join(d, "NOTE.md"), "hello from the project"); return d; };
const base = { system: "sys", user: "hi", maxSteps: 6 };
const provider = (url) => ({ model: "test-model", baseUrl: url });

test("a plain answer: one request, text emitted, usage counted, key sent as a bearer token", async () => {
  const s = await fake({ replies: [reply({ role: "assistant", content: "Hello!" }, { prompt_tokens: 12, completion_tokens: 3 })] });
  const events = [];
  const r = await runApiAgent({ ...base, provider: provider(s.url), key: KEY, tools: createTools({ projectDir: proj() }), emit: (e) => events.push(e) });
  s.close();
  assert.deepEqual(r, { ok: true, text: "Hello!", usage: { input: 12, output: 3, last: 12 } });
  assert.deepEqual(events, [{ kind: "text", text: "Hello!" }]);
  assert.equal(s.seen[0].auth, "Bearer " + KEY); assert.equal(s.seen[0].body.model, "test-model");
  assert.deepEqual(s.seen[0].body.messages.map((m) => m.role), ["system", "user"]);
  assert.deepEqual(s.seen[0].body.tools.map((t) => t.function.name), ["list_dir", "read_file", "search_files"]);
});

test("no key means no Authorization header (local servers)", async () => {
  const s = await fake({ replies: [reply({ role: "assistant", content: "ok" })] });
  await runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit() {} });
  s.close(); assert.equal(s.seen[0].auth, null);
});

test("tool loop: the model reads a file, gets the result as a tool message, then answers; usage adds up", async () => {
  const s = await fake({ replies: [
    reply({ role: "assistant", content: "Let me look.", tool_calls: [call("c1", "read_file", { path: "project/NOTE.md" })] }, { prompt_tokens: 100, completion_tokens: 20 }),
    reply({ role: "assistant", content: "It says hello." }, { prompt_tokens: 150, completion_tokens: 7 }),
  ] });
  const events = [];
  const r = await runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit: (e) => events.push(e) });
  s.close();
  assert.deepEqual(events.map((e) => e.kind + ":" + (e.name || e.text)), ["text:Let me look.", "tool:read_file", "text:It says hello."]);
  assert.equal(events[1].detail, "read_file project/NOTE.md");
  assert.deepEqual(r.usage, { input: 250, output: 27, last: 150 });
  const second = s.seen[1].body.messages;
  assert.deepEqual(second.map((m) => m.role), ["system", "user", "assistant", "tool"]);
  assert.equal(second[2].tool_calls[0].id, "c1"); assert.equal(second[3].tool_call_id, "c1"); assert.match(second[3].content, /1: hello from the project/);
});

test("bad tool calls are answered with an error, never executed: invalid JSON, unknown tool, escape attempt, too many calls", async () => {
  const f = proj();
  const many = Array.from({ length: 10 }, (_, i) => call("m" + i, "list_dir", { path: "." }));
  const s = await fake({ replies: [
    reply({ role: "assistant", content: null, tool_calls: [call("a", "read_file", "{not json"), call("b", "run_shell", { cmd: "whoami" }), call("c", "read_file", { path: "../../etc/passwd" })] }),
    reply({ role: "assistant", content: null, tool_calls: many }),
    reply({ role: "assistant", content: "done" }),
  ] });
  const events = [];
  await runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: f }), emit: (e) => events.push(e) });
  s.close();
  const t1 = s.seen[1].body.messages.filter((m) => m.role === "tool").map((m) => m.content);
  assert.match(t1[0], /not valid JSON/); assert.match(t1[1], /unknown tool/); assert.match(t1[2], /^ERROR/);
  const t2 = s.seen[2].body.messages.filter((m) => m.role === "tool").slice(-10).map((m) => m.content);
  assert.equal(t2.filter((c) => /too many tool calls/.test(c)).length, 2, "only 8 run; every call still gets an answer so the conversation stays valid");
  assert.equal(events.filter((e) => e.kind === "tool").length, 13);
});

test("step limit: stops and says so", async () => {
  const loop = () => reply({ role: "assistant", content: "", tool_calls: [call("x", "list_dir", { path: "." })] });
  const s = await fake({ replies: [loop(), loop(), loop(), loop()] });
  const r = await runApiAgent({ ...base, maxSteps: 3, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit() {} });
  s.close(); assert.equal(r.ok, false); assert.equal(r.stepLimit, true); assert.equal(s.seen.length, 3);
});

test("array content parts are joined; a missing message is a format error", async () => {
  const s = await fake({ replies: [reply({ role: "assistant", content: [{ type: "text", text: "Part A. " }, { type: "text", text: "Part B." }] }), { json: { choices: [{}] } }] });
  const r = await runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit() {} });
  assert.equal(r.text, "Part A. Part B.");
  await assert.rejects(runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit() {} }), (e) => e.code === "prov_format");
  s.close();
});

test("errors: HTTP failures, non-OpenAI replies and unreachable servers; the API key never appears in a message", async () => {
  const mk = (replies) => fake({ replies });
  let s = await mk([{ status: 401, json: { error: { message: `Incorrect API key provided: ${KEY}` } } }]);
  await assert.rejects(chatOnce({ provider: provider(s.url), key: KEY, messages: [], tools: [] }), (e) => e.code === "prov_http" && e.status === 401 && /Incorrect API key/.test(e.message) && !e.message.includes(KEY));
  s.close();
  s = await mk([{ status: 429, raw: "<html>slow down " + KEY + "</html>" }]);
  await assert.rejects(chatOnce({ provider: provider(s.url), key: KEY, messages: [], tools: [] }), (e) => e.status === 429 && !e.message.includes(KEY));
  s.close();
  s = await mk([{ raw: "OK but not json" }]);
  await assert.rejects(chatOnce({ provider: provider(s.url), key: KEY, messages: [], tools: [] }), (e) => e.code === "prov_format");
  s.close();
  const dead = `http://127.0.0.1:${s.url.split(":")[2].split("/")[0]}/v1`;
  await assert.rejects(chatOnce({ provider: provider(dead), key: KEY, messages: [], tools: [] }), (e) => e.code === "prov_unreachable" && !e.message.includes(KEY));
});

test("stopping: aborting while a request is in flight ends the run with code 'aborted'", async () => {
  const s = await fake({ replies: [() => { /* never answers */ }] });
  const ac = new AbortController();
  const p = runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), signal: ac.signal, emit() {} });
  setTimeout(() => ac.abort(), 150);
  await assert.rejects(p, (e) => e.code === "aborted");
  s.close();
});

test("history: only spoken text, newest that fit, starting on a user turn, nothing before a reset", () => {
  const e = [
    { ts: "2026-01-01T10:00:00Z", role: "user", text: "old question" }, { ts: "2026-01-01T10:00:05Z", role: "agent", ev: { kind: "text", text: "old answer" } },
    { ts: "2026-01-01T11:00:00Z", role: "user", text: "q2" }, { ts: "2026-01-01T11:00:01Z", role: "agent", ev: { kind: "tool", name: "read_file" } },
    { ts: "2026-01-01T11:00:02Z", role: "agent", ev: { kind: "text", text: "part 1" } }, { ts: "2026-01-01T11:00:03Z", role: "agent", ev: { kind: "text", text: "part 2" } },
    { ts: "2026-01-01T11:00:04Z", role: "agent", ev: { kind: "result", text: "done", tokens: {} } }, { ts: "2026-01-01T11:00:05Z", role: "agent", ev: { kind: "error", text: "boom" } },
  ];
  assert.deepEqual(buildApiHistory(e), [{ role: "user", content: "old question" }, { role: "assistant", content: "old answer" }, { role: "user", content: "q2" }, { role: "assistant", content: "part 1\npart 2" }]);
  assert.deepEqual(buildApiHistory(e, "2026-01-01T10:30:00Z").map((m) => m.content), ["q2", "part 1\npart 2"], "after a reset, older turns are not sent");
  assert.deepEqual(buildApiHistory(e, null, 20).map((m) => m.content), ["q2", "part 1\npart 2"], "trimmed from the oldest, still starting with a user turn");
  assert.deepEqual(buildApiHistory(null), []);
});

test("system prompt: instructions, mounts, access level and rules, without any real path", () => {
  const w = buildApiSystem({ name: "Researcher", instructions: "You research.", project: "demo", mounts: ["project", "code"], writable: true, today: "2026-12-21" });
  assert.match(w, /^You research\./); assert.match(w, /project\/, code\//); assert.match(w, /read, search and edit/); assert.match(w, /Never commit, push, deploy/); assert.match(w, /Today is 2026-12-21/);
  const r = buildApiSystem({ name: "R", instructions: "x", project: "demo", mounts: ["project"], writable: false });
  assert.match(r, /read-only access/); assert.ok(!/code\/ is the project/.test(r));
});

test("probeProvider: lists models, falls back to a chat when /models is missing, maps 401 and unreachable", async () => {
  let s = await fake({ replies: [], models: (res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: "alpha" }, { id: "models/beta" }] })); } });
  assert.deepEqual(await probeProvider({ provider: { ...provider(s.url), model: "alpha" }, key: KEY }), { models: ["alpha", "beta"], modelFound: true });
  assert.equal((await probeProvider({ provider: { ...provider(s.url), model: "gamma" }, key: "" })).modelFound, false);
  assert.equal(s.seen[0].auth, "Bearer " + KEY); s.close();
  s = await fake({ replies: [reply({ role: "assistant", content: "OK" })], models: (res) => { res.writeHead(404); res.end(); } });
  assert.deepEqual(await probeProvider({ provider: provider(s.url), key: "" }), { models: [], modelFound: true }); s.close();
  s = await fake({ replies: [], models: (res) => { res.writeHead(401); res.end(); } });
  await assert.rejects(probeProvider({ provider: provider(s.url), key: KEY }), (e) => e.code === "prov_auth" && !e.message.includes(KEY)); s.close();
  await assert.rejects(probeProvider({ provider: provider("http://127.0.0.1:1/v1"), key: KEY }), (e) => e.code === "prov_unreachable");
});

test("a model that refuses tool definitions continues as a plain chat, with a notice; other 400s still fail", async () => {
  let s = await fake({ replies: [{ status: 400, json: { error: { message: "registry.ollama.ai/library/tiny:latest does not support tools" } } }, reply({ role: "assistant", content: "Plain answer." })] });
  const events = [];
  const r = await runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit: (e) => events.push(e) });
  assert.equal(r.text, "Plain answer."); assert.deepEqual(events, [{ kind: "notice", noticeKey: "srv.noTools" }, { kind: "text", text: "Plain answer." }]);
  assert.ok(s.seen[0].body.tools.length > 0 && !("tools" in s.seen[1].body), "the retry has no tools");
  s.close();
  s = await fake({ replies: [{ status: 400, json: { error: { message: "model 'nope' not found" } } }] });
  await assert.rejects(runApiAgent({ ...base, provider: provider(s.url), key: "", tools: createTools({ projectDir: proj() }), emit() {} }), (e) => e.status === 400 && /not found/.test(e.message));
  s.close();
});

test("a model that is too slow is reported as a timeout, not as 'unreachable'; local models get a longer wait", async () => {
  const s = await fake({ replies: [() => { /* never answers */ }] });
  await assert.rejects(chatOnce({ provider: provider(s.url), key: "", messages: [], tools: [], timeoutMs: 120 }), (e) => e.code === "prov_timeout" && /longer than/.test(e.message));
  s.close();
  assert.equal(requestTimeoutMs({ preset: "local" }), 15 * 60 * 1000); assert.equal(requestTimeoutMs({ preset: "openai" }), 3 * 60 * 1000);
});
