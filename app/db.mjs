// Local message store: SQLite via Node's built-in node:sqlite (no dependencies). One file on this computer.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            TEXT    NOT NULL,           -- ISO 8601 UTC, set by the server when the message happened
  product       TEXT    NOT NULL,
  target        TEXT    NOT NULL,           -- lead | developer | legal-advisor | ...
  role          TEXT    NOT NULL,           -- user | agent
  kind          TEXT    NOT NULL,           -- user | text | tool | result | error | notice
  text          TEXT,                       -- message text (user text, agent text, tool detail, error text)
  via           TEXT,                       -- 'telegram' when it came from Telegram
  tokens_input        INTEGER,              -- result rows only
  tokens_cache_create INTEGER,
  tokens_cache_read   INTEGER,
  tokens_output       INTEGER,
  cost_usd      REAL,                       -- estimate, result rows only
  payload       TEXT    NOT NULL            -- the original entry as JSON, used to rebuild the chat exactly
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages (product, target, id);
CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages (ts);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);
  // Team-room replies record which agent said them (older databases get the column added once).
  if (!db.prepare("PRAGMA table_info(messages)").all().some((c) => c.name === "agent")) db.exec("ALTER TABLE messages ADD COLUMN agent TEXT");

  const insertStmt = db.prepare(`INSERT INTO messages
    (ts, product, target, role, kind, text, via, tokens_input, tokens_cache_create, tokens_cache_read, tokens_output, cost_usd, payload, agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const historyStmt = db.prepare("SELECT payload FROM messages WHERE product = ? AND target = ? ORDER BY id DESC LIMIT ?");
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");

  // entry = { ts, role: "user", text, via? } | { ts, role: "agent", ev: { kind, ... } }
  function insert(product, target, entry) {
    const ev = entry.role === "agent" ? entry.ev || {} : null;
    const kind = ev ? String(ev.kind || "text") : "user";
    const text = ev ? (ev.text ?? ev.detail ?? null) : (entry.text ?? null);
    const t = ev && ev.tokens ? ev.tokens : null;
    insertStmt.run(
      entry.ts, product, target, entry.role, kind, text == null ? null : String(text), entry.via || null,
      t ? t.input : null, t ? t.cacheCreate : null, t ? t.cacheRead : null, t ? t.output : null,
      ev && typeof ev.cost === "number" ? ev.cost : null, JSON.stringify(entry), entry.agent || null,
    );
  }

  function history(product, target, limit = 300) {
    return historyStmt.all(product, target, limit).reverse().map((r) => JSON.parse(r.payload));
  }

  // One-time import of the old per-chat JSONL files (product__target.jsonl). Files are left in place.
  function importJsonl(dir, targets) {
    if (getMeta.get("jsonl_imported") || !fs.existsSync(dir)) return 0;
    let n = 0;
    db.exec("BEGIN");
    try {
      for (const f of fs.readdirSync(dir)) {
        const m = /^(.+)__([a-z-]+)\.jsonl$/.exec(f);
        if (!m || !targets.includes(m[2])) continue;
        for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
          if (!line.trim()) continue;
          let e; try { e = JSON.parse(line); } catch { continue; }
          if (!e || typeof e.ts !== "string" || (e.role !== "user" && e.role !== "agent")) continue;
          insert(m[1], m[2], e); n++;
        }
      }
      setMeta.run("jsonl_imported", new Date().toISOString());
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return n;
  }

  // Unread = agent bubbles (text or error) newer than the chat's read mark. A chat never opened before counts only
  // from the moment this feature was first used, so old history does not show up as unread.
  if (!getMeta.get("read_baseline")) setMeta.run("read_baseline", new Date().toISOString());
  const unreadStmt = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE product = ? AND target = ? AND role = 'agent' AND kind IN ('text','error') AND ts > ?");
  function markRead(product, target, ts = new Date().toISOString()) { setMeta.run("read:" + product + "|" + target, ts); }
  function unread(product, targets) {
    const base = getMeta.get("read_baseline").value, out = {};
    for (const t of targets) {
      const mark = getMeta.get("read:" + product + "|" + t)?.value || base;
      const n = unreadStmt.get(product, t, mark).n;
      if (n > 0) out[t] = n;
    }
    return out;
  }

  const count = () => db.prepare("SELECT COUNT(*) AS n FROM messages").get().n;
  return { insert, history, importJsonl, count, markRead, unread, close: () => db.close(), raw: db };
}
