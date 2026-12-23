// The whole connect flow through the real server, against a fake Telegram Bot API.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const TOKEN = "123456789:AAH" + "y".repeat(32), BAD = "123456789:REJECTED" + "z".repeat(30);
// ---- fake Telegram ----
const queue = [], sent = [], calls = [];
let nextId = 100;
const tgSrv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"); const m = /^\/bot([^/]+)\/(\w+)/.exec(u.pathname); calls.push(u.pathname + u.search);
  const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (!m) return json({ ok: false }, 404);
  if (m[1].includes("REJECTED")) return json({ ok: false, description: "Unauthorized" }, 401);
  if (m[2] === "getMe") return json({ ok: true, result: { id: 9, username: "my_test_bot", first_name: "Test Bot" } });
  if (m[2] === "getUpdates") {
    const offset = Number(u.searchParams.get("offset") || 0);
    const out = queue.filter((x) => x.update_id >= offset);
    if (out.length) return json({ ok: true, result: out });
    return setTimeout(() => json({ ok: true, result: [] }), 150);
  }
  if (m[2] === "sendMessage") { let b = ""; req.on("data", (c) => b += c); req.on("end", () => { sent.push(JSON.parse(b)); json({ ok: true, result: {} }); }); return; }
  json({ ok: false }, 404);
});
await new Promise((r) => tgSrv.listen(0, "127.0.0.1", r));
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgSrv.address().port}`;
delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID; delete process.env.TELEGRAM_ACCEPT;
// ---- the app ----
const PORT = 4397; process.env.PORT = String(PORT);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const DATA = tmp("tgc-data-"), ROOT = tmp("tgc-root-");
process.env.AGENT_APP_DATA = DATA; process.env.AGENT_TEAM_ROOT = ROOT; process.env.CLAUDE_HOME = tmp("tgc-claude-"); process.env.AGENT_TEAM_LANG = "en";
const { server } = await import("./server.mjs");
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
test.after(() => { server.close(); tgSrv.close(); setTimeout(() => process.exit(0), 500); });  // the app's polling loops would keep the process alive
const token = fs.readFileSync(path.join(DATA, "token.txt"), "utf8").trim(), auth = { cookie: `at=${token}` };
const req = (method, p, body, headers = auth) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { host: `127.0.0.1:${PORT}`, ...headers, ...(body ? { "content-type": "application/json" } : {}) } }, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve({ status: res.statusCode, body: d, json: () => JSON.parse(d) })); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };
const cfgFile = path.join(DATA, "telegram.json");

test("connect from the browser: token check, one-time code, owner message, saved config, settings, test, disconnect", async () => {
  assert.equal((await req("GET", "/api/telegram", undefined, {})).status, 401, "needs auth");
  assert.equal((await req("POST", "/api/telegram/connect", { token: TOKEN }, {})).status, 401);
  let st = (await req("GET", "/api/telegram")).json();
  assert.equal(st.configured, false); assert.equal(st.pairing, null);

  assert.equal((await req("POST", "/api/telegram/connect", { token: "nonsense" })).json().code, "tg_bad_format");
  const rej = await req("POST", "/api/telegram/connect", { token: BAD });
  assert.equal(rej.status, 400); assert.equal(rej.json().code, "tg_rejected");
  assert.equal((await req("GET", "/api/telegram")).json().pairing, null, "a rejected token starts nothing");

  const c = await req("POST", "/api/telegram/connect", { token: TOKEN });
  assert.equal(c.status, 200, c.body);
  assert.ok(!c.body.includes(TOKEN), "the token is never sent back to the browser");
  const code = c.json().pairing.code;
  assert.match(code, /^\d{6}$/); assert.equal(c.json().pairing.bot, "my_test_bot"); assert.equal(c.json().pairing.status, "waiting");
  assert.equal(fs.existsSync(cfgFile), false, "nothing is saved before the owner proves it is them");

  // strangers and wrong codes do not pair
  const now = Math.floor(Date.now() / 1000);
  queue.push({ update_id: nextId++, message: { text: "/pair 000000", date: now, chat: { id: 5, type: "private" }, from: { id: 5, is_bot: false, first_name: "Mallory" } } });
  queue.push({ update_id: nextId++, message: { text: `/pair ${code}`, date: now, chat: { id: -77, type: "group" }, from: { id: 5, is_bot: false, first_name: "Mallory" } } });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await req("GET", "/api/telegram")).json().configured, false, "wrong code and group message are ignored");

  // the owner
  queue.push({ update_id: nextId++, message: { text: `/start ${code}`, date: now, chat: { id: 4242, type: "private" }, from: { id: 4242, is_bot: false, first_name: "Dana", username: "dana" } } });
  st = await until(async () => { const s = (await req("GET", "/api/telegram")).json(); return s.configured ? s : null; });
  assert.equal(st.bot, "my_test_bot"); assert.equal(st.chat, "Dana"); assert.equal(st.accept, false); assert.equal(st.notify, "always"); assert.equal(st.source, "file");
  const saved = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  assert.equal(saved.botToken, TOKEN); assert.equal(saved.chatId, "4242"); assert.equal(saved.accept, false, "tasks from Telegram stay off until asked for");
  assert.ok(!JSON.stringify(st).includes(TOKEN));
  assert.ok(sent.some((m) => String(m.chat_id) === "4242" && /Connected/.test(m.text)), "a confirmation went to the owner's chat");
  await until(async () => (await req("GET", "/api/telegram")).json().pairing === null);   // terminal status was delivered once, then cleared

  // settings
  assert.equal((await req("POST", "/api/telegram/settings", { notify: "sometimes" })).json().code, "tg_bad_settings");
  assert.equal((await req("POST", "/api/telegram/settings", { botToken: "evil", chatId: "1", notify: "errors", includeSummary: false })).status, 200);
  const after = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  assert.equal(after.botToken, TOKEN, "settings cannot replace the token"); assert.equal(after.chatId, "4242"); assert.equal(after.notify, "errors"); assert.equal(after.includeSummary, false);
  calls.length = 0;
  assert.equal((await req("POST", "/api/telegram/settings", { accept: true })).json().accept, true);
  await until(async () => calls.some((c) => c.includes("getUpdates") && /offset=\d+/.test(c)));
  const off = Number(/offset=(\d+)/.exec(calls.find((c) => c.includes("getUpdates") && c.includes("offset=")))[1]);
  assert.ok(off > 0, "polling starts after the pairing message, which is never run as a task");
  assert.equal((await req("POST", "/api/telegram/settings", { accept: false })).json().accept, false);

  // test message
  sent.length = 0;
  assert.equal((await req("POST", "/api/telegram/test")).status, 200);
  assert.ok(sent.some((m) => String(m.chat_id) === "4242"));

  // disconnect
  const del = await req("DELETE", "/api/telegram");
  assert.equal(del.status, 200); assert.equal(del.json().configured, false);
  assert.equal(fs.existsSync(cfgFile), false, "the token is deleted from disk");
  assert.equal((await req("POST", "/api/telegram/test")).json().code, "tg_not_configured");
  assert.equal((await req("POST", "/api/telegram/settings", { accept: true })).json().code, "tg_not_configured");
});

test("cancel stops a pairing and the token is forgotten; a second connect replaces the first", async () => {
  const a = await req("POST", "/api/telegram/connect", { token: TOKEN });
  const codeA = a.json().pairing.code;
  const b = await req("POST", "/api/telegram/connect", { token: TOKEN });
  const codeB = b.json().pairing.code;
  assert.notEqual(codeA, codeB);
  const now = Math.floor(Date.now() / 1000);
  queue.push({ update_id: nextId++, message: { text: `/pair ${codeA}`, date: now, chat: { id: 1, type: "private" }, from: { id: 1, is_bot: false, first_name: "Old" } } });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await req("GET", "/api/telegram")).json().configured, false, "the replaced code no longer works");
  assert.equal((await req("POST", "/api/telegram/cancel")).status, 200);
  assert.equal((await req("GET", "/api/telegram")).json().pairing, null);
  queue.push({ update_id: nextId++, message: { text: `/pair ${codeB}`, date: now, chat: { id: 2, type: "private" }, from: { id: 2, is_bot: false, first_name: "Late" } } });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal((await req("GET", "/api/telegram")).json().configured, false, "after cancel nothing can pair");
  assert.equal(fs.existsSync(cfgFile), false);
});
