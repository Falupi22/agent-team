import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { openDb } from "./db.mjs";
const await_import_sqlite = () => createRequire(import.meta.url)("node:sqlite");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "db-"));
const u = (ts, text, extra = {}) => ({ ts, role: "user", text, ...extra });
const a = (ts, ev) => ({ ts, role: "agent", ev });

test("insert and history: order, limit, isolation per product and agent", () => {
  const db = openDb(":memory:");
  db.insert("p1", "lead", u("2026-12-18T10:00:00.000Z", "one"));
  db.insert("p1", "lead", a("2026-12-18T10:00:05.000Z", { kind: "text", text: "two" }));
  db.insert("p1", "developer", u("2026-12-18T10:01:00.000Z", "other agent"));
  db.insert("p2", "lead", u("2026-12-18T10:02:00.000Z", "other product"));
  db.insert("p1", "lead", u("2026-12-18T10:03:00.000Z", "three"));
  assert.deepEqual(db.history("p1", "lead").map((e) => e.text ?? e.ev.text), ["one", "two", "three"]);
  assert.deepEqual(db.history("p1", "lead", 2).map((e) => e.text ?? e.ev.text), ["two", "three"], "limit keeps the newest, oldest first");
  assert.equal(db.history("p1", "developer").length, 1);
  assert.equal(db.history("nope", "lead").length, 0);
  assert.equal(db.count(), 5);
});

test("entries round-trip exactly, including timestamp, via and result tokens", () => {
  const db = openDb(":memory:");
  const result = a("2026-12-18T10:00:09.000Z", { kind: "result", ok: true, text: "done", denials: ["Bash: git push"], cost: 0.1234, tokens: { input: 2, cacheCreate: 3, cacheRead: 4, output: 5 }, context: 9 });
  db.insert("p", "lead", u("2026-12-18T10:00:00.000Z", "שלום עולם 🚀", { via: "telegram" }));
  db.insert("p", "lead", result);
  const h = db.history("p", "lead");
  assert.deepEqual(h[0], u("2026-12-18T10:00:00.000Z", "שלום עולם 🚀", { via: "telegram" }));
  assert.deepEqual(h[1], result);
  const row = db.raw.prepare("SELECT kind, via, tokens_input, tokens_cache_create, tokens_cache_read, tokens_output, cost_usd FROM messages WHERE kind = 'result'").get();
  assert.deepEqual({ ...row }, { kind: "result", via: null, tokens_input: 2, tokens_cache_create: 3, tokens_cache_read: 4, tokens_output: 5, cost_usd: 0.1234 });
  assert.equal(db.raw.prepare("SELECT via FROM messages WHERE role = 'user'").get().via, "telegram");
});

test("room replies keep their sender; an old database without the column is upgraded", () => {
  const db = openDb(":memory:");
  db.insert("p", "room", { ts: "2026-12-18T10:00:00.000Z", role: "agent", agent: "developer", ev: { kind: "text", text: "hi" } });
  assert.equal(db.history("p", "room")[0].agent, "developer");
  assert.equal(db.raw.prepare("SELECT agent FROM messages").get().agent, "developer");
  const f = path.join(tmp(), "old.db");
  const { DatabaseSync } = await_import_sqlite();
  const old = new DatabaseSync(f);
  old.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, product TEXT NOT NULL, target TEXT NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, text TEXT, via TEXT, tokens_input INTEGER, tokens_cache_create INTEGER, tokens_cache_read INTEGER, tokens_output INTEGER, cost_usd REAL, payload TEXT NOT NULL);");
  old.exec("INSERT INTO messages (ts, product, target, role, kind, text, payload) VALUES ('2026-12-17T00:00:00.000Z','p','lead','user','user','old','{\"ts\":\"2026-12-17T00:00:00.000Z\",\"role\":\"user\",\"text\":\"old\"}')");
  old.close();
  const up = openDb(f);
  assert.equal(up.history("p", "lead")[0].text, "old");
  up.insert("p", "room", { ts: "2026-12-18T10:00:00.000Z", role: "agent", agent: "sales-advisor", ev: { kind: "text", text: "new" } });
  assert.equal(up.history("p", "room")[0].agent, "sales-advisor");
  up.close();
});

test("hostile text is stored literally (parameterized queries)", () => {
  const db = openDb(":memory:");
  const evil = "'); DROP TABLE messages; --";
  db.insert("p", "lead", u("2026-12-18T10:00:00.000Z", evil));
  assert.equal(db.history("p", "lead")[0].text, evil);
  assert.equal(db.count(), 1);
});

test("data survives closing and reopening the file", () => {
  const f = path.join(tmp(), "m.db");
  let db = openDb(f); db.insert("p", "lead", u("2026-12-18T10:00:00.000Z", "kept")); db.close();
  db = openDb(f);
  assert.equal(db.history("p", "lead")[0].text, "kept");
  db.close();
});

test("JSONL import: once only, skips junk, keeps timestamps, leaves files in place", () => {
  const dir = tmp();
  const lines = [JSON.stringify(u("2026-12-17T08:00:00.000Z", "old q")), "not json", JSON.stringify({ role: "user", text: "no ts" }), JSON.stringify(a("2026-12-17T08:00:03.000Z", { kind: "text", text: "old a" })), ""];
  fs.writeFileSync(path.join(dir, "my-product__lead.jsonl"), lines.join("\n"));
  fs.writeFileSync(path.join(dir, "weird__not-a-target.jsonl"), JSON.stringify(u("2026-12-17T08:00:00.000Z", "ignored")) + "\n");
  const db = openDb(":memory:");
  assert.equal(db.importJsonl(dir, ["lead", "developer"]), 2);
  assert.equal(db.importJsonl(dir, ["lead", "developer"]), 0, "second call is a no-op");
  const h = db.history("my-product", "lead");
  assert.deepEqual(h.map((e) => e.ts), ["2026-12-17T08:00:00.000Z", "2026-12-17T08:00:03.000Z"]);
  assert.ok(fs.existsSync(path.join(dir, "my-product__lead.jsonl")));
  assert.equal(openDb(":memory:").importJsonl(path.join(dir, "missing"), ["lead"]), 0);
});

test("unread: counts agent text/error bubbles newer than the read mark, per product and chat", () => {
  const db = openDb(":memory:");
  const at = (s) => new Date(Date.now() + s * 1000).toISOString(); // after the baseline set on open
  db.insert("p1", "lead", a(at(-3600), { kind: "text", text: "old, before the feature" }));
  db.insert("p1", "lead", u(at(1), "my message"));
  db.insert("p1", "lead", a(at(2), { kind: "tool", detail: "Read x" }));
  db.insert("p1", "lead", a(at(3), { kind: "text", text: "reply 1" }));
  db.insert("p1", "lead", a(at(4), { kind: "text", text: "reply 2" }));
  db.insert("p1", "lead", a(at(5), { kind: "result", text: "done", cost: 0.1 }));
  db.insert("p1", "developer", a(at(6), { kind: "error", text: "boom" }));
  db.insert("p1", "room", a(at(7), { kind: "text", text: "room reply" }));
  db.insert("p2", "lead", a(at(8), { kind: "text", text: "other product" }));
  const targets = ["room", "lead", "developer", "sales-advisor"];
  assert.deepEqual(db.unread("p1", targets), { room: 1, lead: 2, developer: 1 }, "only text/error bubbles; no tools, results, user rows or old history");
  assert.deepEqual(db.unread("p2", targets), { lead: 1 });
  db.markRead("p1", "lead", at(100));
  assert.deepEqual(db.unread("p1", targets), { room: 1, developer: 1 }, "reading one chat leaves the others");
  db.insert("p1", "lead", a(at(200), { kind: "text", text: "new after reading" }));
  assert.equal(db.unread("p1", targets).lead, 1);
  db.markRead("p1", "lead", at(300)); // test rows are dated in the future; real messages are never newer than "now"
  assert.equal(db.unread("p1", targets).lead, undefined, "a newer read mark clears it");
});
