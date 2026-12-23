import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { isValidBotToken, matchPairUpdate, validateSettings, publicStatus, readConfigFile, writeConfigFile, deleteConfigFile, newPairCode, getMe } from "./telegram-config.mjs";

const TOKEN = "123456789:AAH" + "x".repeat(32);
const msg = (over = {}, text = "/pair 123456") => ({ update_id: 1, message: { text, date: Math.floor(Date.now() / 1000), chat: { id: 42, type: "private" }, from: { id: 42, is_bot: false, first_name: "Dana", last_name: "L", username: "dana" }, ...over } });

test("bot token format", () => {
  assert.ok(isValidBotToken(TOKEN));
  for (const bad of ["", "abc", "123:short", "123456789:" + "x".repeat(30) + " ", "../etc/passwd", null, 5, "123456789:AA\nBB" + "x".repeat(30)]) assert.equal(isValidBotToken(bad), false, String(bad));
});

test("pairing code: six digits, and only the exact owner message matches", () => {
  for (let i = 0; i < 50; i++) assert.match(newPairCode(), /^\d{6}$/);
  assert.deepEqual(matchPairUpdate(msg(), "123456"), { chatId: "42", name: "Dana L", username: "dana" });
  assert.ok(matchPairUpdate(msg({}, "/start 123456"), "123456"), "the t.me deep link sends /start <code>");
  assert.ok(matchPairUpdate(msg({}, "/pair@MyBot 123456"), "123456"));
  assert.equal(matchPairUpdate(msg(), "654321"), null, "wrong code");
  assert.equal(matchPairUpdate(msg({}, "please /pair 123456"), "123456"), null, "must be the whole message");
  assert.equal(matchPairUpdate(msg({}, "/pair 1234567"), "123456"), null);
  assert.equal(matchPairUpdate(msg({ chat: { id: 42, type: "group" } }), "123456"), null, "groups never pair");
  assert.equal(matchPairUpdate(msg({ from: { id: 7, is_bot: false } }), "123456"), null, "sender must be the chat itself");
  assert.equal(matchPairUpdate(msg({ from: { id: 42, is_bot: true } }), "123456"), null, "bots never pair");
  assert.equal(matchPairUpdate(msg({ date: Math.floor(Date.now() / 1000) - 3600 }), "123456"), null, "old messages are ignored");
  assert.equal(matchPairUpdate({}, "123456"), null); assert.equal(matchPairUpdate(null, "123456"), null);
});

test("settings validation: only known keys with the right types", () => {
  assert.deepEqual(validateSettings({ notify: "errors", includeSummary: false, accept: true }), { notify: "errors", includeSummary: false, accept: true });
  assert.deepEqual(validateSettings({}), {});
  assert.deepEqual(validateSettings({ botToken: "x", chatId: "1", notify: "off" }), { notify: "off" }, "the token and chat id can never be changed through settings");
  for (const bad of [{ notify: "sometimes" }, { accept: "yes" }, { includeSummary: 1 }]) assert.equal(validateSettings(bad).code, "tg_bad_settings");
});

test("config file: written atomically, read back, deleted; publicStatus never contains the token", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgcfg-"));
  assert.equal(readConfigFile(dir), null);
  writeConfigFile(dir, { botToken: TOKEN, chatId: "42", notify: "always", includeSummary: true, accept: false, botUsername: "my_bot", chatName: "Dana L" });
  assert.equal(readConfigFile(dir).botToken, TOKEN);
  assert.ok(!fs.existsSync(path.join(dir, "telegram.json.tmp")), "no temp file left behind");
  const st = publicStatus({ cfg: { botToken: TOKEN, chatId: "42", notify: "always", includeSummary: true, accept: false }, source: "file", file: readConfigFile(dir), pairing: { status: "waiting", code: "111222", bot: { username: "my_bot" }, expires: 5, token: TOKEN }, lastError: null });
  assert.equal(JSON.stringify(st).includes(TOKEN), false, "the token is never part of the status");
  assert.equal(st.bot, "my_bot"); assert.equal(st.pairing.code, "111222");
  assert.equal(publicStatus({ cfg: null, pairing: { status: "paired", code: "111222", bot: { username: "b" }, expires: 1, chat: { name: "D" } } }).pairing.code, null, "the code is only shown while waiting");
  assert.equal(deleteConfigFile(dir), true); assert.equal(readConfigFile(dir), null); assert.equal(deleteConfigFile(dir), false);
});

test("getMe: parses the bot, maps 401 to tg_rejected and network failure to tg_unreachable, never leaks the token", async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(req.url.includes("REJECTED") ? 401 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.includes("REJECTED") ? { ok: false, description: "Unauthorized" } : { ok: true, result: { id: 9, username: "my_bot", first_name: "My Bot" } }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.deepEqual(await getMe(TOKEN), { id: 9, username: "my_bot", name: "My Bot" });
    await assert.rejects(getMe("123456789:REJECTED" + "x".repeat(20)), (e) => e.code === "tg_rejected");
    srv.close(); await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(getMe(TOKEN), (e) => e.code === "tg_unreachable" && !e.message.includes(TOKEN));
  } finally { delete process.env.TELEGRAM_API_BASE; srv.close(); }
});
