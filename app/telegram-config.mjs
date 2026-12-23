// Connecting a Telegram bot from the app (instead of the terminal script): check the token, prove who the owner is
// with a one-time code, and keep the settings file. The bot token is a secret: it is written only to
// <data>/telegram.json, never returned by the API, never logged.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const TG_BASE = () => process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
export const PAIR_MINUTES = 10;
export const isValidBotToken = (t) => typeof t === "string" && /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(t);
export const NOTIFY_MODES = ["always", "errors", "off"];

const redact = (text, token) => String(text).split(token).join("***");

// Asks Telegram who this token belongs to. Throws an Error with .code: tg_rejected (401/404) or tg_unreachable.
export async function getMe(botToken) {
  let res, j = {};
  try { res = await fetch(`${TG_BASE()}/bot${botToken}/getMe`, { signal: AbortSignal.timeout(10000) }); }
  catch (e) { throw Object.assign(new Error(redact(e.message, botToken)), { code: "tg_unreachable" }); }
  try { j = await res.json(); } catch { /* not json */ }
  if (res.status === 401 || res.status === 404 || (res.ok && j.ok === false)) throw Object.assign(new Error("Telegram rejected the token"), { code: "tg_rejected" });
  if (!res.ok || !j.ok || !j.result?.username) throw Object.assign(new Error(`Telegram getMe ${res.status}`), { code: "tg_unreachable" });
  return { id: j.result.id, username: String(j.result.username), name: String(j.result.first_name || j.result.username) };
}

export const newPairCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, "0");

// A message proves ownership when it is a private chat message from a person (not a bot), sent recently,
// and its text is exactly "/pair <code>" or "/start <code>" (what the t.me link sends). Returns the chat or null.
export function matchPairUpdate(update, code, now = Date.now()) {
  const m = update && update.message;
  if (!m || typeof m.text !== "string" || !m.chat || !m.from) return null;
  if (m.chat.type !== "private" || m.from.is_bot || String(m.chat.id) !== String(m.from.id)) return null;
  if (typeof m.date === "number" && now / 1000 - m.date > PAIR_MINUTES * 60 + 60) return null;
  const mt = /^\/(?:pair|start)(?:@\w+)?\s+(\d{6})\s*$/.exec(m.text.trim());
  if (!mt || mt[1] !== code) return null;
  const name = [m.from.first_name, m.from.last_name].filter(Boolean).join(" ") || m.from.username || String(m.chat.id);
  return { chatId: String(m.chat.id), name, username: m.from.username || null };
}

const fileOf = (dataDir) => path.join(dataDir, "telegram.json");
export function readConfigFile(dataDir) { try { return JSON.parse(fs.readFileSync(fileOf(dataDir), "utf8")); } catch { return null; } }
export function writeConfigFile(dataDir, cfg) {
  fs.mkdirSync(dataDir, { recursive: true });
  const f = fileOf(dataDir), tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });  // owner-only where the OS supports it
  fs.renameSync(tmp, f);
}
export function deleteConfigFile(dataDir) { try { fs.rmSync(fileOf(dataDir)); return true; } catch { return false; } }

// Validates the settings form. Returns { error, code } or the cleaned patch.
export function validateSettings(body) {
  const patch = {};
  if (body?.notify !== undefined) { if (!NOTIFY_MODES.includes(body.notify)) return { code: "tg_bad_settings", error: "Invalid settings" }; patch.notify = body.notify; }
  for (const k of ["includeSummary", "accept"]) if (body?.[k] !== undefined) { if (typeof body[k] !== "boolean") return { code: "tg_bad_settings", error: "Invalid settings" }; patch[k] = body[k]; }
  return patch;
}

// What the browser may see: never the token.
export function publicStatus({ cfg, source, file, pairing, lastError }) {
  return {
    configured: !!cfg, source: cfg ? source : null, bot: file?.botUsername || null, chat: file?.chatName || null,
    notify: cfg?.notify || null, includeSummary: cfg ? cfg.includeSummary : null, accept: !!cfg?.accept, lastError: lastError || null,
    pairing: pairing ? { status: pairing.status, code: pairing.status === "waiting" ? pairing.code : null, bot: pairing.bot.username, expiresAt: pairing.expires, error: pairing.error || null, chat: pairing.status === "paired" ? pairing.chat.name : null } : null,
  };
}
