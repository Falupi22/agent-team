// Telegram notifications (Bot API). The bot token is a secret: it lives only in env vars or
// <workspace>/.data/telegram.json (local, never in source) and is never logged or sent anywhere but api.telegram.org.
import fs from "node:fs";
import path from "node:path";
import { tr } from "./i18n.mjs";

const TG_BASE = () => process.env.TELEGRAM_API_BASE || "https://api.telegram.org";

export function loadTelegramConfig(dataDir, env = process.env) {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dataDir, "telegram.json"), "utf8")); } catch { /* optional */ }
  const botToken = env.TELEGRAM_BOT_TOKEN || file.botToken;
  const chatId = env.TELEGRAM_CHAT_ID || file.chatId;
  if (!botToken || !chatId) return null;
  const notify = ["always", "errors", "off"].includes(file.notify) ? file.notify : "always";
  // `accept` lets you give tasks from Telegram. Off unless explicitly set to true in telegram.json.
  return { botToken: String(botToken), chatId: String(chatId), includeSummary: file.includeSummary !== false, notify, accept: file.accept === true || env.TELEGRAM_ACCEPT === "1" };
}

export function formatNotification({ product, target, ok, text, denials = [], includeSummary = true, maxSummary = 600, lang = "en", labels = {} }) {
  const key = "tg.label." + target, own = tr(lang, key);
  const who = own !== key ? own : labels[target] || target;
  const head = `${ok ? "✅" : "❌"} ${product} · ${who} ${tr(lang, ok ? "tg.finished" : "tg.failed")}`;
  const lines = [head];
  if (includeSummary && text) {
    const t = String(text).replace(/\*\*/g, "").replace(/\s+\n/g, "\n").trim();
    lines.push("", t.length > maxSummary ? t.slice(0, maxSummary) + "…" : t);
  }
  if (denials.length) lines.push("", tr(lang, "tg.denied", { n: denials.length }));
  return lines.join("\n").slice(0, 3500);
}

// Only the owner's private chat may give commands: chat id AND sender id must match, chat must be private.
export function isAuthorizedUpdate(update, cfg, now = Date.now()) {
  const m = update && update.message;
  if (!m || typeof m.text !== "string" || !m.chat || !m.from) return false;
  if (m.chat.type !== "private" || m.from.is_bot) return false;
  if (String(m.chat.id) !== cfg.chatId || String(m.from.id) !== cfg.chatId) return false;
  if (typeof m.date === "number" && now / 1000 - m.date > 600) return false; // never act on stale backlog
  return m.text.length > 0 && m.text.length <= 4000;
}

export const helpText = (lang, agents) => tr(lang, "tg.help", { agents: agents.join(", ") });

// Pure parser. Returns {type, ...}; the server decides what to do. Free text is never executed by the parser.
export function parseCommand(raw, { products, targets, current }) {
  const text = String(raw || "").trim();
  if (!text) return { type: "ignore" };
  if (text.startsWith("/")) {
    const [c, ...rest] = text.split(/\s+/);
    const cmd = c.toLowerCase().split("@")[0]; const arg = rest.join(" ").trim();
    switch (cmd) {
      case "/start": case "/help": return { type: "help" };
      case "/products": return { type: "products" };
      case "/use": return products.includes(arg) ? { type: "use", product: arg } : { type: "error", code: "unknownProject", arg };
      case "/to": return targets.includes(arg) ? { type: "to", target: arg } : { type: "error", code: "unknownAgent", arg };
      case "/stop": return { type: "stop" };
      case "/status": return { type: "send", preset: "status" };
      case "/daily": return { type: "send", preset: "daily" };
      default: return { type: "error", code: "unknownCommand" };
    }
  }
  const m = /^([A-Za-z0-9][A-Za-z0-9_-]*)(?:\/([a-z-]+))?:\s*([\s\S]+)$/.exec(text);
  if (m && products.includes(m[1])) {
    if (m[2] && !targets.includes(m[2])) return { type: "error", code: "unknownAgent", arg: m[2] };
    return { type: "send", product: m[1], target: m[2], text: m[3].trim() };
  }
  return { type: "send", text };
}

export async function getUpdates(cfg, offset) {
  const q = new URLSearchParams({ timeout: "25", allowed_updates: JSON.stringify(["message"]) });
  if (offset) q.set("offset", String(offset));
  const res = await fetch(`${TG_BASE()}/bot${cfg.botToken}/getUpdates?${q}`, { signal: AbortSignal.timeout(35000) });
  let j = {}; try { j = await res.json(); } catch { /* non-json */ }
  if (!res.ok || !j.ok) throw new Error(`Telegram getUpdates ${res.status}: ${j.description || "unknown"}`);
  return j.result || [];
}

export async function sendTelegram(cfg, text) {
  const res = await fetch(`${TG_BASE()}/bot${cfg.botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: cfg.chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000),
  });
  let j = {}; try { j = await res.json(); } catch { /* non-json */ }
  if (!res.ok || j.ok === false) throw new Error(`Telegram error ${res.status}: ${j.description || "unknown"}`);
  return true;
}
