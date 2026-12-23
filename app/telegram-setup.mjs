// One-time setup: node app/telegram-setup.mjs   (or: npm run telegram-setup)
// 1) In Telegram, talk to @BotFather, send /newbot, and copy the bot token it gives you.
// 2) Run this script and paste the token when asked (it stays on your machine).
// 3) Send any message to your new bot in Telegram; the script finds your chat id and saves it.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { sendTelegram } from "./telegram.mjs";
import { DATA } from "./paths.mjs";

const dataDir = DATA;
fs.mkdirSync(dataDir, { recursive: true });
const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const botToken = (await rl.question("Bot token from BotFather: ")).trim();
if (!/^\d+:[\w-]{20,}$/.test(botToken)) { console.error("That does not look like a bot token."); process.exit(1); }

console.log("Now open your bot in Telegram and send it any message (for example: hi). Waiting up to 2 minutes...");
let chatId = null;
for (let i = 0; i < 40 && !chatId; i++) {
  const r = await fetch(`${base}/bot${botToken}/getUpdates`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) { console.error("Telegram rejected the token:", j.description || r.status); process.exit(1); }
  const msg = [...(j.result || [])].reverse().find((u) => u.message?.chat?.type === "private");
  if (msg) { chatId = String(msg.message.chat.id); console.log(`Found chat with ${msg.message.from?.first_name || "you"}.`); }
  else await new Promise((res) => setTimeout(res, 3000));
}
if (!chatId) { console.error("No message received. Run the script again after messaging the bot."); process.exit(1); }

console.log("\nOptional: let this bot also RECEIVE tasks from you (only from your own private chat).");
console.log("Anyone who gets into your Telegram account could then edit files in your product folders (never push/commit/delete: those stay blocked).");
const accept = /^y(es)?$/i.test((await rl.question("Allow giving tasks from Telegram? (y/N): ")).trim());

const file = path.join(dataDir, "telegram.json");
fs.writeFileSync(file, JSON.stringify({ botToken, chatId, notify: "always", includeSummary: true, accept }, null, 2));
await sendTelegram({ botToken, chatId }, "✅ Agent Team is connected to Telegram. You will get a message here when an agent finishes a task.");
console.log(`Saved ${file} and sent a test message. Restart the app to enable notifications.`);
rl.close();
