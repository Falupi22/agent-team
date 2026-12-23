import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { loadTelegramConfig, formatNotification, sendTelegram, parseCommand, isAuthorizedUpdate, getUpdates, helpText } from "./telegram.mjs";

const ctx = { products: ["my-product", "other"], targets: ["lead", "developer"], current: {} };

test("accept is off unless explicitly true", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-"));
  fs.writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ botToken: "1:abc", chatId: 42, accept: "yes" }));
  assert.equal(loadTelegramConfig(dir, {}).accept, false);
  fs.writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ botToken: "1:abc", chatId: 42, accept: true }));
  assert.equal(loadTelegramConfig(dir, {}).accept, true);
});

test("authorization: only the owner's private chat, fresh, bounded", () => {
  const cfg = { chatId: "42" }; const now = 1_000_000_000_000;
  const ok = { message: { text: "hi", date: now / 1000 - 5, chat: { id: 42, type: "private" }, from: { id: 42, is_bot: false } } };
  assert.equal(isAuthorizedUpdate(ok, cfg, now), true);
  const clone = (f) => { const c = JSON.parse(JSON.stringify(ok)); f(c.message); return c; };
  assert.equal(isAuthorizedUpdate(clone((m) => { m.chat.id = 7; }), cfg, now), false, "other chat");
  assert.equal(isAuthorizedUpdate(clone((m) => { m.from.id = 7; }), cfg, now), false, "other sender");
  assert.equal(isAuthorizedUpdate(clone((m) => { m.chat.type = "group"; }), cfg, now), false, "group chat");
  assert.equal(isAuthorizedUpdate(clone((m) => { m.from.is_bot = true; }), cfg, now), false, "bot sender");
  assert.equal(isAuthorizedUpdate(clone((m) => { m.date = now / 1000 - 3600; }), cfg, now), false, "stale backlog");
  assert.equal(isAuthorizedUpdate(clone((m) => { m.text = "x".repeat(4001); }), cfg, now), false, "too long");
  assert.equal(isAuthorizedUpdate({ edited_message: ok.message }, cfg, now), false, "not a new message");
  assert.equal(isAuthorizedUpdate({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, photo: [] } }, cfg, now), false, "no text");
});

test("parseCommand: commands, prefixes and free text", () => {
  assert.equal(parseCommand("/help", ctx).type, "help");
  assert.equal(parseCommand("/start", ctx).type, "help");
  assert.deepEqual(parseCommand("/use other", ctx), { type: "use", product: "other" });
  assert.equal(parseCommand("/use ../evil", ctx).type, "error");
  assert.deepEqual(parseCommand("/to developer", ctx), { type: "to", target: "developer" });
  assert.equal(parseCommand("/to security-auditor", ctx).type, "error");
  assert.deepEqual(parseCommand("/status@MyBot", ctx), { type: "send", preset: "status" });
  assert.deepEqual(parseCommand("/daily", ctx), { type: "send", preset: "daily" });
  assert.deepEqual(parseCommand("/rm -rf", ctx), { type: "error", code: "unknownCommand" });
  assert.deepEqual(parseCommand("/use ../evil", ctx), { type: "error", code: "unknownProject", arg: "../evil" });
  assert.deepEqual(parseCommand("my-product: fix login", ctx), { type: "send", product: "my-product", target: undefined, text: "fix login" });
  assert.deepEqual(parseCommand("my-product/developer: fix login", ctx), { type: "send", product: "my-product", target: "developer", text: "fix login" });
  assert.equal(parseCommand("my-product/hacker: x", ctx).type, "error");
  assert.deepEqual(parseCommand("unknown-product: hello", ctx), { type: "send", text: "unknown-product: hello" }, "unknown prefix is just text");
  assert.deepEqual(parseCommand("  plain task  ", ctx), { type: "send", text: "plain task" });
  assert.equal(parseCommand("   ", ctx).type, "ignore");
});

test("getUpdates passes the offset and parses results", async () => {
  const seen = [];
  const srv = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, result: [{ update_id: 5 }] })); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await getUpdates({ botToken: "1:abc" }, 9);
    assert.deepEqual(r, [{ update_id: 5 }]);
    assert.match(seen[0], /offset=9/); assert.match(seen[0], /^\/bot1:abc\/getUpdates/);
  } finally { srv.close(); delete process.env.TELEGRAM_API_BASE; }
});

test("config: env wins, missing values mean disabled, bad notify falls back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-"));
  assert.equal(loadTelegramConfig(dir, {}), null);
  fs.writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ botToken: "1:abc", chatId: 42, notify: "weird", includeSummary: false }));
  let c = loadTelegramConfig(dir, {});
  assert.deepEqual([c.botToken, c.chatId, c.notify, c.includeSummary], ["1:abc", "42", "always", false]);
  c = loadTelegramConfig(dir, { TELEGRAM_BOT_TOKEN: "9:zzz", TELEGRAM_CHAT_ID: "7" });
  assert.deepEqual([c.botToken, c.chatId], ["9:zzz", "7"]);
  assert.equal(loadTelegramConfig(dir, { TELEGRAM_BOT_TOKEN: "9:zzz" }) && 1, 1); // file chatId still completes it
});

test("format: success, failure, summary toggle, truncation, denials", () => {
  const ok = formatNotification({ product: "my-product", target: "developer", ok: true, text: "**done** fixed", denials: [] });
  assert.match(ok, /^✅ my-product · Developer finished/); assert.match(ok, /done fixed/); assert.ok(!ok.includes("**"));
  assert.match(formatNotification({ product: "p", target: "lead", ok: false, text: "boom" }), /^❌ p · Team lead failed/);
  assert.ok(!formatNotification({ product: "p", target: "lead", ok: true, text: "secret detail", includeSummary: false }).includes("secret"));
  const long = formatNotification({ product: "p", target: "lead", ok: true, text: "x".repeat(5000) });
  assert.ok(long.length < 800 && long.includes("…"));
  assert.match(formatNotification({ product: "p", target: "lead", ok: true, text: "", denials: ["a", "b"] }), /2 actions were blocked/);
});

test("send: posts to the Bot API, surfaces errors without leaking the token", async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => b += c); req.on("end", () => {
      seen.push({ url: req.url, body: JSON.parse(b) });
      if (req.url.includes("BAD")) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, description: "Unauthorized" })); }
      else { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true })); }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal(await sendTelegram({ botToken: "123:GOOD", chatId: "42" }, "hello"), true);
    assert.equal(seen[0].url, "/bot123:GOOD/sendMessage");
    assert.deepEqual([seen[0].body.chat_id, seen[0].body.text], ["42", "hello"]);
    await assert.rejects(() => sendTelegram({ botToken: "123:BAD", chatId: "42" }, "x"), (e) => /401/.test(e.message) && !e.message.includes("123:BAD"));
  } finally { srv.close(); delete process.env.TELEGRAM_API_BASE; }
});

test("notifications and help speak the chosen language; custom agents use their own label", () => {
  const he = formatNotification({ product: "p", target: "developer", ok: true, text: "x", lang: "he" });
  assert.match(he, /^✅ p · מפתח סיים/);
  assert.match(formatNotification({ product: "p", target: "researcher", ok: true, text: "x", labels: { researcher: "Researcher" } }), /^✅ p · Researcher finished/);
  assert.match(formatNotification({ product: "p", target: "ghost", ok: true, text: "x" }), /^✅ p · ghost finished/);
  assert.match(helpText("en", ["lead", "researcher"]), /\/to <agent> choose an agent: lead, researcher/);
  assert.match(helpText("he", ["lead"]), /בחירת אייג'נט: lead/);
});
