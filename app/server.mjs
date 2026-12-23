// Local chat + board for the agent team. Zero dependencies; Node 22+. Listens on 127.0.0.1 only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  TARGETS, AGENT_TARGETS, isValidProductName, isValidTarget, isValidDate, hostAllowed, originAllowed,
  parseCodePath, parseBoard, buildArgs, mapEvent, buildCarryover, DEFAULT_AUTO_RESET_TOKENS,
  isValidChatTarget, parseMentions, buildRoomPrompt, MENTION_ALIASES, parseProductConfig, buildRoster, parseHandoffs, buildReportMessage, MAX_HANDOFFS, MAX_HANDOFF_ROUNDS,
} from "./lib.mjs";
import { openDb } from "./db.mjs";
import { ROOT, DATA, TEMPLATE, CLAUDE_HOME, AGENTS_DIR, SKILLS_DIR } from "./paths.mjs";
import { defaultsStatus, installDefaults } from "./installer.mjs";
import { claudeStatus, makeRunner } from "./setup-check.mjs";
import { listProjects, addProject } from "./projects.mjs";
import { loadTeam, initTeam, addAgent, removeAgent, restoreAgent, customAliases, readApiInstructions, harnessOf, setLead, addStarterTeam, starterInstructions, validateHarness } from "./team.mjs";
import { runCli, buildCliPrompt, CLI_PRESETS } from "./cli-run.mjs";
import { validateProvider, keyIsSet, resolveKey, redact } from "./providers.mjs";
import { createTools } from "./agent-tools.mjs";
import { runApiAgent, buildApiHistory, buildApiSystem, probeProvider } from "./provider-run.mjs";
import { listSkills, createSkill, removeSkill, getAgentSkills, setAgentSkills } from "./skills.mjs";
import { loadTelegramConfig, formatNotification, sendTelegram, getUpdates, isAuthorizedUpdate, parseCommand, helpText } from "./telegram.mjs";
import { getMe, newPairCode, matchPairUpdate, readConfigFile, writeConfigFile, deleteConfigFile, validateSettings, publicStatus, isValidBotToken, PAIR_MINUTES } from "./telegram-config.mjs";
import { tr, clientDict, isLang, DEFAULT_LANG, DIR } from "./i18n.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(ROOT, { recursive: true });
const CHATS = path.join(DATA, "chats");
const PORT = Number(process.env.PORT || 4317);
// Node's spawn() does not apply PATHEXT on Windows, so resolve claude.exe ourselves.
function resolveClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.platform !== "win32") return "claude";
  const dirs = (process.env.PATH || "").split(path.delimiter).concat(path.join(process.env.USERPROFILE || "", ".local", "bin"));
  for (const d of dirs) { const f = path.join(d, "claude.exe"); if (d && fs.existsSync(f)) return f; }
  return "claude.exe";
}
const CLAUDE_BIN = resolveClaude();
const RUN_TIMEOUT_MS = 30 * 60 * 1000;
fs.mkdirSync(CHATS, { recursive: true });

// ---- auth token (stable across restarts, local file) ----
const tokenFile = path.join(DATA, "token.txt");
if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString("hex"));
const TOKEN = fs.readFileSync(tokenFile, "utf8").trim();
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const cookieToken = (req) => /(?:^|;\s*)at=([0-9a-f]+)/.exec(req.headers.cookie || "")?.[1] || "";

// ---- state ----
const stateFile = path.join(DATA, "state.json");
let state = { sessions: {} };
try { state = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { /* first run */ }
const saveState = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
const tg = { cfg: loadTelegramConfig(DATA), lastError: null };
// UI language: chosen in the browser, kept in state.json; AGENT_TEAM_LANG sets the first-run default.
const lang = () => (isLang(state.lang) ? state.lang : isLang(process.env.AGENT_TEAM_LANG) ? process.env.AGENT_TEAM_LANG : DEFAULT_LANG);
const T = (key, vars) => tr(lang(), key, vars);
// Claude Code status for the tutorial (cached for 30 s; "fresh" forces a new check)
let claudeCache = null;
async function claudeInfo(fresh) {
  if (!fresh && claudeCache && Date.now() - claudeCache.at < 30000) return claudeCache.v;
  const env = process.env.CLAUDE_HOME ? { ...process.env, CLAUDE_CONFIG_DIR: CLAUDE_HOME } : process.env;
  const v = await claudeStatus(makeRunner(CLAUDE_BIN, env));
  claudeCache = { at: Date.now(), v };
  return v;
}
async function notifyTelegram(product, target, result, fromTelegram = false) {
  const cfg = tg.cfg;
  if (!cfg || cfg.notify === "off" || (cfg.notify === "errors" && result.ok && !fromTelegram)) return;
  try {
    // Someone asked from Telegram and is waiting for the answer: send it fuller.
    await sendTelegram(cfg, formatNotification({ product, target, ok: result.ok, text: result.text, denials: result.denials, includeSummary: cfg.includeSummary || fromTelegram, maxSummary: fromTelegram ? 3000 : 600, lang: lang(), labels: Object.fromEntries(team.agents.map((a) => [a.id, a.name])) }));
    tg.lastError = null;
  } catch (e) { tg.lastError = String(e.message).replace(cfg.botToken, "***"); }
}
let restarting = false;     // set once a restart was accepted: no new runs start
const runs = new Map(); // "product|target" -> { child, startedAt }
const sseClients = new Set();

function broadcast(product, target, ev, ts = new Date().toISOString(), agent) {
  const msg = `data: ${JSON.stringify({ product, target, ev, ts, agent })}\n\n`;
  for (const res of sseClients) res.write(msg);
}
// All chat messages live in a local SQLite file (app/data/messages.db).
const db = openDb(path.join(DATA, "messages.db"));
const imported = db.importJsonl(CHATS, TARGETS);
if (imported) console.log(`Imported ${imported} old chat messages into messages.db`);
const readChat = (p, t, n = 300) => db.history(p, t, n);
// Stores one message and returns its timestamp, so the live event carries the same time as the saved row.
function appendChat(p, t, entry) {
  const rec = { ts: new Date().toISOString(), ...entry };
  db.insert(p, t, rec);
  return rec.ts;
}
// ---- products ----
const listProducts = () => listProjects(ROOT);
// ---- the team: built-in agents plus the ones the user added (team.json) ----
initTeam({ root: ROOT, hasProjects: listProducts().length > 0 });   // a fresh install starts empty, ready to set up
let team = loadTeam(ROOT);
const reloadTeam = () => { team = loadTeam(ROOT); };
const customIds = () => team.agents.map((a) => a.id);
const hiddenIds = () => team.hidden || [];                             // built-in agents the user removed from the team
const allTargets = () => [...TARGETS.filter((t) => !hiddenIds().includes(t)), ...customIds()];   // "lead", built-ins, custom
const agentFileIds = () => [...AGENT_TARGETS, ...team.agents.filter((a) => !a.provider && !a.cli).map((a) => a.id)];   // every agent with a Claude Code definition file
const agentIds = () => agentFileIds().filter((a) => !hiddenIds().includes(a) && harnessOf(team, a)?.kind === "claude");   // everything that runs with --agent
// The team lead's view of the team, and what it may not call as a Claude Code subagent.
const runsOnLabel = (h) => (!h ? "nothing yet" : h.kind === "claude" ? "Claude Code" : h.kind === "api" ? `${h.provider.preset} API (${h.provider.model})` : `the ${h.cli.command} command line`);
const agentName = (id) => (id === "lead" ? "Team lead" : AGENT_TARGETS.includes(id) ? tr("en", "ui.agent." + id) : team.agents.find((a) => a.id === id)?.name || id);
const agentDesc = (id) => (AGENT_TARGETS.includes(id) ? tr("en", "ui.agent." + id + ".sub") : team.agents.find((a) => a.id === id)?.description || "");
const teamMembers = () => allTargets().filter((id) => id !== "lead").map((id) => { const h = harnessOf(team, id); return { id, name: agentName(id), description: agentDesc(id), runsOn: runsOnLabel(h), subagent: h?.kind === "claude" }; });
const blockedSubagents = () => AGENT_TARGETS.filter((a) => !agentIds().includes(a));
const leadRoster = () => buildRoster(teamMembers(), { canUseSubagents: team.lead?.kind === "claude" });
// Instructions for an agent that does not run on Claude Code (Claude Code reads its own agent files).
function instructionsFor(product, id) {
  if (id === "lead") return readIf(path.join(productDir(product), "CLAUDE.md")) || `You are the team lead for the project "${product}". Keep BOARD.md, STATUS.md and DAILY/ up to date.`;
  if (AGENT_TARGETS.includes(id)) return starterInstructions(AGENTS_DIR, id) || agentDesc(id);
  const a = team.agents.find((x) => x.id === id);
  return readApiInstructions(ROOT, id) || a?.description || "";
}
const teamAliases = () => Object.fromEntries(Object.entries({ ...MENTION_ALIASES, ...customAliases(team) }).filter(([, id]) => !hiddenIds().includes(id)));
const productDir = (name) => path.join(ROOT, name);
const readIf = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
function productConfig(name) {
  return parseProductConfig(readIf(path.join(productDir(name), "app.json")));
}

// ---- running an agent turn ----
// Private chat: startRun(product, agent, text)            -> one resumed session per (product, agent).
// Team room:    startRun(product, agent, text, {room:true}) -> stateless run that sees an excerpt of the room.
function startRun(product, agent, text, opts = {}) {
  if (restarting) return; // the app is about to restart (only reachable in the few ms after an accepted restart)
  const room = !!opts.room;
  const harness = harnessOf(team, agent);
  const chatTarget = room ? "room" : agent;                 // where its messages are stored and shown
  const key = room ? `${product}|room:${agent}` : `${product}|${agent}`;
  const from = room ? agent : undefined;                    // in the room every reply is tagged with its sender
  const save = (ev) => broadcast(product, chatTarget, ev, appendChat(product, chatTarget, { role: "agent", ...(from ? { agent: from } : {}), ev }), from);
  const dir = productDir(product);
  const codePathRaw = parseCodePath(readIf(path.join(dir, "CONTEXT.md")));
  const codePath = codePathRaw && fs.existsSync(codePathRaw) ? codePathRaw : null;
  const cfg = productConfig(product);
  const via = opts.via || (opts.fromTelegram ? "telegram" : undefined);
  // when the run ends: the caller's callback, and the team lead's hand-offs (private chat only)
  const done = (r) => {
    try { if (opts.onDone) opts.onDone(r); } catch { /* the callback's problem */ }
    if (agent === "lead" && !room && r && r.ok) dispatchHandoffs(product, r.text || "", opts.depth || 0);
  };
  if (!harness) {   // only the team lead can be unset (a fresh install)
    save({ kind: "error", text: T("srv.leadNotSet") });
    return done({ ok: false, text: "" });
  }
  const leadExtra = agent === "lead" ? leadRoster() : "";
  if (harness.kind === "api") return startApiRun({ product, agent, a: { name: agentName(agent), provider: harness.provider }, instructions: [instructionsFor(product, agent), leadExtra].filter(Boolean).join("\n\n"), text, opts, via, room, chatTarget, key, from, save, dir, codePath, done });
  if (harness.kind === "cli") return startCliRun({ product, agent, cli: harness.cli, text, opts, via, room, chatTarget, key, from, save, dir, codePath, done, extra: leadExtra });

  let prompt = text, sessionId;
  if (room) {
    prompt = buildRoomPrompt(readChat(product, "room", 40), agent, product);
  } else {
    // Auto-reset: a resumed chat re-reads its whole history on every message. Past the limit, start fresh
    // (files hold the real state) and hand the new session a short excerpt of the last exchange.
    state.ctx = state.ctx || {};
    const limit = Number.isFinite(cfg.autoResetTokens) ? cfg.autoResetTokens : DEFAULT_AUTO_RESET_TOKENS;
    if (limit > 0 && state.sessions[key] && (state.ctx[key] || 0) > limit) {
      const was = state.ctx[key];
      prompt = buildCarryover(readChat(product, agent, 40)) + text;
      delete state.sessions[key]; delete state.ctx[key]; saveState();
      save({ kind: "notice", text: T("srv.resetNotice", { k: Math.round(was / 1000), limit: Math.round(limit / 1000) }) });
    }
    sessionId = state.sessions[key];
  }

  const args = buildArgs({
    agents: agentIds(), blockedAgents: blockedSubagents(), appendSystemPrompt: leadExtra,
    target: agent, sessionId, codePath,
    extraAllowed: Array.isArray(cfg.extraAllowedTools) ? cfg.extraAllowedTools.filter((t) => typeof t === "string") : [],
  });
  // If CLAUDE_HOME is set, Claude Code must read agents and settings from the same place this app writes them.
  const env = process.env.CLAUDE_HOME ? { ...process.env, CLAUDE_CONFIG_DIR: CLAUDE_HOME } : process.env;
  const child = spawn(CLAUDE_BIN, args, { cwd: dir, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  runs.set(key, { child, startedAt: Date.now() });
  if (!room) {
    const ue = { kind: "user", text, ...(via ? { via } : {}) };
    broadcast(product, chatTarget, ue, appendChat(product, chatTarget, { role: "user", text, ...(via ? { via } : {}) }));
  }
  broadcast(product, chatTarget, { kind: "state", running: true }, undefined, from);

  const timer = setTimeout(() => killTree(child), RUN_TIMEOUT_MS);
  let buf = "", errBuf = "", gotResult = false, lastResult = null;
  const handleLine = (line) => {
    if (!line.trim()) return;
    let obj; try { obj = JSON.parse(line); } catch { return; }
    for (const ev of mapEvent(obj)) {
      if (ev.kind === "session") { if (!room) { state.sessions[key] = ev.sessionId; saveState(); } continue; }
      if (ev.kind === "result") {
        gotResult = true; lastResult = ev;
        if (!room && typeof ev.context === "number") { state.ctx[key] = ev.context; saveState(); }
      }
      save(ev);
    }
  };
  child.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i; while ((i = buf.indexOf("\n")) >= 0) { handleLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  child.stderr.on("data", (d) => { errBuf = (errBuf + d.toString("utf8")).slice(-2000); });
  child.on("error", (e) => save({ kind: "error", text: `Could not start claude: ${e.message}` }));
  child.on("close", (code) => {
    clearTimeout(timer);
    handleLine(buf);
    runs.delete(key);
    if (!gotResult) save({ kind: "error", text: `Run ended without a result (exit ${code}). ${errBuf.trim()}` });
    broadcast(product, chatTarget, { kind: "state", running: false }, undefined, from);
    notifyTelegram(product, agent, lastResult || { ok: false, text: T("srv.noResult", { code }), denials: [] }, !!opts.fromTelegram);
    done(lastResult || { ok: false, text: "" });
  });
  child.stdin.end(prompt); // prompt via stdin: user text never touches the command line
}

// ---- the team lead hands out work: "@id: brief" blocks in its reply go to those agents; their reports go back to it ----
function dispatchHandoffs(product, text, depth) {
  const members = allTargets().filter((a) => a !== "lead");
  const hs = parseHandoffs(text, teamAliases()).filter((h) => members.includes(h.agent));
  if (!hs.length) return;
  const note = (t) => { const ev = { kind: "notice", text: t }; broadcast(product, "lead", ev, appendChat(product, "lead", { role: "agent", ev })); };
  if (depth >= MAX_HANDOFF_ROUNDS) return note(T("srv.handoffLimit", { n: MAX_HANDOFF_ROUNDS }));
  const go = hs.slice(0, MAX_HANDOFFS), reports = [];
  let pending = go.length;
  const back = () => {
    const msg = buildReportMessage(reports);
    const send = (tries) => {
      if (runs.has(`${product}|lead`)) { if (tries < 600) setTimeout(() => send(tries + 1), 3000); return; }   // the lead is busy: wait for it (up to 30 min)
      startRun(product, "lead", msg, { via: "team", depth: depth + 1 });
    };
    send(0);
  };
  note(T("srv.handoff", { list: go.map((h) => "@" + h.agent).join(", ") }) + (hs.length > go.length ? " " + T("srv.handoffMore", { n: MAX_HANDOFFS }) : ""));
  for (const h of go) {
    if (runs.has(`${product}|${h.agent}`)) { reports.push({ agent: h.agent, ok: false, text: "(busy with another task: not started)" }); if (--pending === 0) back(); continue; }
    startRun(product, h.agent, h.brief, { via: "lead", onDone: (r) => { reports.push({ agent: h.agent, ok: !!(r && r.ok), text: r && r.text }); if (--pending === 0) back(); } });
  }
}

// ---- command-line agents (Codex CLI, Gemini CLI, Aider...): one run of the program per message ----
function startCliRun({ product, agent, cli, text, opts, via, room, chatTarget, key, from, save, dir, codePath, done, extra }) {
  const history = room ? [] : buildApiHistory(readChat(product, agent, 60), state.apiReset?.[key] || null, 12000);
  const userMsg = room ? buildRoomPrompt(readChat(product, "room", 40), agent, product) : text;
  if (!room) broadcast(product, chatTarget, { kind: "user", text, ...(via ? { via } : {}) }, appendChat(product, chatTarget, { role: "user", text, ...(via ? { via } : {}) }));
  const prompt = buildCliPrompt({ name: agentName(agent), instructions: instructionsFor(product, agent), project: product, history, user: userMsg, extra });
  const entry = { startedAt: Date.now(), child: null };
  runs.set(key, entry);
  broadcast(product, chatTarget, { kind: "state", running: true }, undefined, from);
  // the team lead works in the project folder (board, status); the others in the code folder when there is one
  const cwd = agent === "lead" ? dir : (codePath || dir);
  let result = null;
  runCli({ cli, prompt, cwd, timeoutMs: RUN_TIMEOUT_MS, onStart: (c) => { entry.child = c; } }).then((r) => {
    if (r.text) save({ kind: "text", text: r.text });
    if (r.notFound) save({ kind: "error", text: T("srv.cliNotFound", { cmd: cli.command }) });
    else if (entry.stopped) save({ kind: "error", text: T("srv.stopped") });
    else if (r.timedOut) save({ kind: "error", text: T("srv.cliTimeout") });
    else if (!r.ok) save({ kind: "error", text: T("srv.cliFailed", { code: r.code, err: r.stderr.slice(-600) }) });
    result = { kind: "result", ok: r.ok && !entry.stopped, text: r.text, denials: [], tokens: null, cost: null, context: null };
    save(result);
  }).catch((e) => save({ kind: "error", text: String(e.message) })).finally(() => {
    runs.delete(key);
    broadcast(product, chatTarget, { kind: "state", running: false }, undefined, from);
    notifyTelegram(product, agent, result || { ok: false, text: "", denials: [] }, !!opts.fromTelegram);
    done(result || { ok: false, text: "" });
  });
}

// A message in the team room goes to whoever is @mentioned (the team lead if nobody is).
function roomSend(product, text, opts = {}) {
  const pm = parseMentions(text, customAliases(team));
  const agents = pm.agents.filter((a) => !hiddenIds().includes(a));          // a removed agent is treated as unknown
  const unknown = [...pm.unknown, ...pm.agents.filter((a) => hiddenIds().includes(a))];
  const busy = agents.filter((a) => runs.has(`${product}|room:${a}`));
  const go = agents.filter((a) => !busy.includes(a));
  const ue = { kind: "user", text, mentions: agents, ...(opts.fromTelegram ? { via: "telegram" } : {}) };
  broadcast(product, "room", ue, appendChat(product, "room", { role: "user", text, mentions: agents, ...(ue.via ? { via: ue.via } : {}) }));
  const note = (t) => { const ev = { kind: "notice", text: t }; broadcast(product, "room", ev, appendChat(product, "room", { role: "agent", agent: "system", ev })); };
  if (unknown.length) note(T("srv.unknownTag", { list: unknown.map((u) => "@" + u).join(", ") }));
  if (busy.length) note(T("srv.busyTag", { list: busy.map((a) => "@" + a).join(", ") }));
  for (const a of go) startRun(product, a, text, { room: true, fromTelegram: opts.fromTelegram });
  return { sent: go, busy };
}
// ---- API-based agents (GPT, Gemini, local models): a tool loop over the OpenAI chat API, confined by agent-tools.mjs ----
function startApiRun({ product, agent, a, instructions, text, opts, via, room, chatTarget, key, from, save, dir, codePath, done }) {
  const provider = a.provider, apiKey = resolveKey(provider), writable = provider.access === "edit";
  // earlier turns are read BEFORE this message is stored, so it is not included twice
  const history = room ? [] : buildApiHistory(readChat(product, agent, 80), state.apiReset?.[key] || null, provider.preset === "local" ? 6000 : 24000);   // local servers often have small context windows
  const userMsg = room ? buildRoomPrompt(readChat(product, "room", 40), agent, product) : text;
  if (!room) {
    const ue = { kind: "user", text, ...(via ? { via } : {}) };
    broadcast(product, chatTarget, ue, appendChat(product, chatTarget, { role: "user", text, ...(via ? { via } : {}) }));
  }
  const controller = new AbortController();
  runs.set(key, { abort: () => controller.abort(), startedAt: Date.now() });
  broadcast(product, chatTarget, { kind: "state", running: true }, undefined, from);
  const timer = setTimeout(() => controller.abort(), RUN_TIMEOUT_MS);
  const tools = createTools({ projectDir: dir, codeDir: codePath, writable });
  const system = buildApiSystem({ name: a.name, instructions: instructions || "", project: product, mounts: tools.mounts, writable });
  let result = null, failure = null;
  (async () => {
    if (!keyIsSet(provider)) throw Object.assign(new Error(T("srv.noKey", { env: provider.keyEnv })), { code: "prov_no_key" });
    const r = await runApiAgent({ provider, key: apiKey, system, history, user: userMsg, tools, signal: controller.signal, emit: (ev) => save(ev.noticeKey ? { kind: "notice", text: T(ev.noticeKey) } : ev) });
    if (r.stepLimit) save({ kind: "notice", text: T("srv.stepLimit") });
    result = { kind: "result", ok: r.ok, text: r.text || "", denials: [], tokens: { input: r.usage.input, cacheCreate: 0, cacheRead: 0, output: r.usage.output }, cost: null, context: r.usage.last || null };
    save(result);
  })().catch((e) => {
    failure = e.code === "aborted" ? T("srv.stopped") : redact(e.message, apiKey);
    save({ kind: "error", text: failure });
  }).finally(() => {
    clearTimeout(timer); runs.delete(key);
    broadcast(product, chatTarget, { kind: "state", running: false }, undefined, from);
    notifyTelegram(product, agent, result || { ok: false, text: failure || "", denials: [] }, !!opts.fromTelegram);
    done(result || { ok: false, text: "" });
  });
}
const stopRun = (r) => { r.stopped = true; if (r.child) killTree(r.child); else if (r.abort) r.abort(); };
const roomRunning = (product) => allTargets().filter((a) => runs.has(`${product}|room:${a}`));
const killRoom = (product) => { let n = 0; for (const a of allTargets()) { const r = runs.get(`${product}|room:${a}`); if (r) { stopRun(r); n++; } } return n; };
function killTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill("SIGTERM");
}

// ---- Telegram -> tasks (only when telegram.json has "accept": true; owner's private chat only) ----
async function tgReply(text) {
  try { await sendTelegram(tg.cfg, text.slice(0, 3500)); } catch (e) { tg.lastError = String(e.message).replace(tg.cfg.botToken, "***"); }
}
async function handleTelegramText(text) {
  const products = listProducts();
  const cur = state.tg || (state.tg = {});
  if (!cur.product && products.length === 1) cur.product = products[0];
  if (!cur.target) cur.target = "lead";
  const cmd = parseCommand(text, { products, targets: allTargets(), current: cur });
  switch (cmd.type) {
    case "ignore": return;
    case "help": return tgReply(helpText(lang(), allTargets()));
    case "error": return tgReply("⚠️ " + T(cmd.code === "unknownCommand" ? "tg.err.unknownCommand" : cmd.code === "unknownAgent" ? "tg.err.unknownAgent" : "tg.err.unknownProject", { arg: cmd.arg || T("tg.empty") }));
    case "products": return tgReply(products.length ? T("tg.products", { list: products.map((p) => `${p === cur.product ? "▶ " : "• "}${p}`).join("\n"), target: cur.target }) : T("tg.noProducts"));
    case "use": cur.product = cmd.product; saveState(); return tgReply(T("tg.use", { product: cmd.product }));
    case "to": cur.target = cmd.target; saveState(); return tgReply(T("tg.to", { target: cmd.target }));
    case "stop": {
      const r = cur.product && runs.get(`${cur.product}|${cur.target}`);
      if (r) stopRun(r);
      return tgReply(T(r ? "tg.stopping" : "tg.noRun"));
    }
    case "send": {
      const product = cmd.product || cur.product, target = cmd.target || cur.target;
      if (!product) return tgReply(T("tg.noProject"));
      if (!products.includes(product)) return tgReply(T("tg.unknownProject"));
      if (runs.has(`${product}|${target}`)) return tgReply(T("tg.busy", { product, target }));
      if (target === "lead" && !team.lead) return tgReply(T("srv.leadNotSet"));
      startRun(product, target, cmd.text ?? T("tg.preset." + cmd.preset), { fromTelegram: true });
      return tgReply(T("tg.received", { product, target }));
    }
  }
}
// Long-polling for tasks. Restartable: every start/stop bumps a generation, and a loop that is no longer current stops
// without touching its updates (Telegram re-delivers anything we did not acknowledge).
let tgGen = 0;
const tgSecret = (e, token) => String(e.message).split(token || "\u0000").join("***");
const stopTelegramPolling = () => { tgGen++; };
function startTelegramPolling() {
  const cfg = tg.cfg;
  if (!cfg || !cfg.accept) return;
  const gen = ++tgGen;
  (async () => {
    let backoff = 2000;
    while (gen === tgGen) {
      try {
        const updates = await getUpdates(cfg, state.tgOffset);
        if (gen !== tgGen) return;
        backoff = 2000;
        for (const u of updates) {
          if (gen !== tgGen) return;
          state.tgOffset = u.update_id + 1; saveState(); // advance first: a crash must never replay a command
          if (isAuthorizedUpdate(u, cfg)) await handleTelegramText(u.message.text).catch((e) => { tg.lastError = tgSecret(e, cfg.botToken); });
        }
      } catch (e) {
        if (gen !== tgGen) return;
        tg.lastError = tgSecret(e, cfg.botToken);
        await new Promise((r) => setTimeout(r, backoff)); backoff = Math.min(backoff * 2, 60000);
      }
    }
  })();
}

// ---- connecting a bot from the browser: token -> one-time code sent to the bot -> saved ----
const tgSource = () => (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID ? "env" : "file");
const reloadTelegram = () => { tg.cfg = loadTelegramConfig(DATA); };
let pairing = null; // { token, bot, code, expires, status: waiting|paired|expired|error, chat, error, cancelled }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function runPairing(p) {
  let offset;
  while (!p.cancelled && p.status === "waiting") {
    if (Date.now() > p.expires) { p.status = "expired"; break; }
    let updates;
    try { updates = await getUpdates({ botToken: p.token }, offset); }
    catch (e) { if (/webhook/i.test(e.message)) { p.status = "error"; p.error = "tg_webhook"; break; } await sleep(3000); continue; }
    if (p.cancelled) break;
    for (const u of updates) { offset = u.update_id + 1; const m = matchPairUpdate(u, p.code); if (m) { p.chat = m; p.status = "paired"; break; } }
  }
  const token = p.token; p.token = null;                       // the secret does not outlive the pairing
  if (p.status !== "paired") return;
  writeConfigFile(DATA, { botToken: token, chatId: p.chat.chatId, notify: "always", includeSummary: true, accept: false, botUsername: p.bot.username, chatName: p.chat.name });
  state.tgOffset = offset; saveState();                        // the pairing message is acknowledged: it is never run as a task
  reloadTelegram(); tg.lastError = null;
  try { await sendTelegram(tg.cfg, T("tg.connected")); } catch (e) { tg.lastError = tgSecret(e, token); }
}
const cancelPairing = () => { if (pairing) { pairing.cancelled = true; pairing.token = null; } };

// ---- http ----
// The page is a single file; the server fills in the language, its text and the custom agents.
const inlineJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
function renderIndex() {
  const l = lang();
  const boot = `<script>window.__LANG=${inlineJson(l)};window.__I18N=${inlineJson(clientDict(l))};window.__CUSTOM_AGENTS=${inlineJson(team.agents)};window.__HIDDEN_AGENTS=${inlineJson(hiddenIds())};window.__LEAD=${inlineJson(team.lead)};window.__BUILTINS=${inlineJson(team.builtins)};</script>`;
  return fs.readFileSync(path.join(here, "public", "index.html"), "utf8")
    .replace("<!--BOOT-->", () => boot).replace('lang="__LANG__" dir="__DIR__"', () => `lang="${l}" dir="${DIR[l]}"`).replace("__TITLE__", () => tr(l, "ui.title"));
}
const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", (c) => { n += c.length; if (n > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export const server = http.createServer(async (req, res) => {
  try {
    if (!hostAllowed(req.headers.host, PORT) || !originAllowed(req.headers.origin, PORT)) return send(res, 403, { error: "forbidden" });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (req.method === "GET" && url.pathname === "/") {
      const t = url.searchParams.get("t");
      if (t && safeEq(t, TOKEN)) {
        res.writeHead(302, { location: "/", "set-cookie": `at=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
        return res.end();
      }
      if (!safeEq(cookieToken(req), TOKEN)) return send(res, 401, "Open the URL printed by the server (it contains the access token).", "text/plain; charset=utf-8");
      return send(res, 200, renderIndex(), "text/html; charset=utf-8");
    }
    if (!safeEq(cookieToken(req), TOKEN)) return send(res, 401, { error: "unauthorized" });

    const parts = url.pathname.split("/").filter(Boolean); // api, products, :p, ...
    if (parts[0] !== "api") return send(res, 404, { error: "not found" });

    if (req.method === "GET" && parts[1] === "events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hi\n\n");
      sseClients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25000);
      req.on("close", () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }

    if (parts[1] === "lang" && parts.length === 2) {
      if (req.method === "GET") return send(res, 200, { lang: lang() });
      if (req.method === "POST") {
        let body; try { body = JSON.parse(await readBody(req, 1024)); } catch { return send(res, 400, { error: "bad json" }); }
        if (!isLang(body?.lang)) return send(res, 400, { error: "unknown language" });
        state.lang = body.lang; saveState();
        return send(res, 200, { lang: state.lang });
      }
    }
    if (parts[1] === "telegram") {
      const statusNow = () => publicStatus({ cfg: tg.cfg, source: tgSource(), file: readConfigFile(DATA), pairing, lastError: tg.lastError });
      const bad = (status, code, error) => send(res, status, { code, error });
      if (req.method === "GET" && parts.length === 2) { const out = statusNow(); if (pairing && pairing.status !== "waiting") pairing = null; return send(res, 200, out); }
      if (req.method === "POST" && parts[2] === "test") {
        if (!tg.cfg) return bad(400, "tg_not_configured", "telegram not configured");
        try { await sendTelegram(tg.cfg, T("tg.test")); tg.lastError = null; return send(res, 200, { ok: true }); }
        catch (e) { tg.lastError = tgSecret(e, tg.cfg.botToken); return send(res, 502, { error: tg.lastError }); }
      }
      if (req.method === "POST" && parts[2] === "connect") {
        if (tgSource() === "env") return bad(409, "tg_env", "Telegram is configured through environment variables");
        let body; try { body = JSON.parse(await readBody(req, 4 * 1024)); } catch { return bad(400, "bad_json", "bad json"); }
        const token = typeof body?.token === "string" ? body.token.trim() : "";
        if (!isValidBotToken(token)) return bad(400, "tg_bad_format", "That does not look like a bot token");
        let bot; try { bot = await getMe(token); } catch (e) { return bad(e.code === "tg_rejected" ? 400 : 502, e.code || "tg_unreachable", e.message); }
        cancelPairing(); stopTelegramPolling();
        pairing = { token, bot, code: newPairCode(), expires: Date.now() + PAIR_MINUTES * 60000, status: "waiting" };
        runPairing(pairing).catch((e) => { pairing && (pairing.status = "error", pairing.error = "tg_unreachable"); tg.lastError = tgSecret(e, token); });
        return send(res, 200, statusNow());
      }
      if (req.method === "POST" && parts[2] === "cancel") { cancelPairing(); pairing = null; startTelegramPolling(); return send(res, 200, statusNow()); }
      if (req.method === "POST" && parts[2] === "settings") {
        if (tgSource() === "env") return bad(409, "tg_env", "Telegram is configured through environment variables");
        const file = readConfigFile(DATA); if (!file || !tg.cfg) return bad(400, "tg_not_configured", "Telegram is not connected");
        let body; try { body = JSON.parse(await readBody(req, 4 * 1024)); } catch { return bad(400, "bad_json", "bad json"); }
        const patch = validateSettings(body); if (patch.error) return bad(400, patch.code, patch.error);
        writeConfigFile(DATA, { ...file, ...patch });
        reloadTelegram(); stopTelegramPolling(); startTelegramPolling();
        return send(res, 200, statusNow());
      }
      if (req.method === "DELETE" && parts.length === 2) {
        if (tgSource() === "env") return bad(409, "tg_env", "Telegram is configured through environment variables");
        cancelPairing(); pairing = null; stopTelegramPolling(); deleteConfigFile(DATA); reloadTelegram(); tg.lastError = null;
        return send(res, 200, statusNow());
      }
      return send(res, 404, { error: "not found" });
    }
    if (req.method === "GET" && parts[1] === "mentions") return send(res, 200, { aliases: teamAliases() });
    if (req.method === "POST" && parts[1] === "restart" && parts.length === 2) {
      // Restart only when no agent is running, so nobody's work is cut off.
      if (runs.size > 0) return send(res, 409, { error: "running", running: [...runs.keys()] });
      restarting = true;
      res.on("finish", () => setTimeout(restartSelf, 100));
      return send(res, 200, { ok: true });
    }
    if (parts[1] === "setup") {
      if (req.method === "GET" && parts.length === 2) {
        const claude = await claudeInfo(url.searchParams.get("fresh") === "1");
        return send(res, 200, {
          node: process.version, nodeOk: Number(process.versions.node.split(".")[0]) >= 22, claude,
          apiKeyInEnv: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
          workspace: ROOT, defaults: defaultsStatus({ agentsDir: AGENTS_DIR, skillsDir: SKILLS_DIR, claudeHome: CLAUDE_HOME }),
          projects: listProducts().length, customAgents: team.agents.length, telegram: !!tg.cfg,
          lead: team.lead ? team.lead.kind : null, teamSize: allTargets().filter((a) => a !== "lead").length,
        });
      }
      if (req.method === "POST" && parts[2] === "install-defaults") {
        if (!defaultsStatus({ agentsDir: AGENTS_DIR, skillsDir: SKILLS_DIR, claudeHome: CLAUDE_HOME }).available) return send(res, 404, { code: "no_defaults", error: "This install has no default agents to copy" });
        return send(res, 200, { ok: true, ...installDefaults({ agentsDir: AGENTS_DIR, skillsDir: SKILLS_DIR, claudeHome: CLAUDE_HOME }) });
      }
      return send(res, 404, { error: "not found" });
    }
    if (parts[1] === "tutorial" && parts.length === 2) {
      if (req.method === "GET") return send(res, 200, { done: state.tutorialDone === true });
      if (req.method === "POST") {
        let body; try { body = JSON.parse(await readBody(req, 1024)); } catch { return send(res, 400, { code: "bad_json", error: "bad json" }); }
        state.tutorialDone = body?.done === true; saveState();
        return send(res, 200, { done: state.tutorialDone });
      }
    }
    if (parts[1] === "providers" && parts[2] === "test" && req.method === "POST") {
      let body; try { body = JSON.parse(await readBody(req, 8 * 1024)); } catch { return send(res, 400, { code: "bad_json", error: "bad json" }); }
      const p = validateProvider({ ...(body?.provider || {}), model: body?.provider?.model || "model" });
      if (p.error) return send(res, 400, { code: p.code, error: p.error });
      if (!keyIsSet(p)) return send(res, 400, { code: "prov_no_key", error: p.keyEnv, env: p.keyEnv });
      try { return send(res, 200, { ok: true, ...(await probeProvider({ provider: p, key: resolveKey(p) })) }); }
      catch (e) { return send(res, e.code === "prov_auth" ? 400 : 502, { code: e.code || "prov_unreachable", error: redact(e.message, resolveKey(p)), status: e.status }); }
    }
    if (parts[1] === "skills") {
      if (req.method === "GET" && parts.length === 2) return send(res, 200, { skills: listSkills(CLAUDE_HOME) });
      if (req.method === "POST" && parts.length === 2) {
        let body; try { body = JSON.parse(await readBody(req, 64 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
        const r = createSkill({ claudeHome: CLAUDE_HOME, body });
        return r.status === 201 ? send(res, 201, { ok: true, skill: r.skill }) : send(res, r.status, { code: r.code, error: r.error });
      }
      if (req.method === "DELETE" && parts.length === 3) {
        const attachedTo = agentFileIds().filter((a) => (getAgentSkills(CLAUDE_HOME, a)?.attached || []).includes(parts[2]));
        if (attachedTo.length) return send(res, 409, { code: "skill_in_use", error: "Attached to: " + attachedTo.join(", ") });
        const r = removeSkill({ claudeHome: CLAUDE_HOME, id: parts[2] });
        return r.status === 200 ? send(res, 200, { ok: true }) : send(res, r.status, { code: r.code, error: r.error });
      }
      return send(res, 404, { error: "not found" });
    }
    // ---- setting up the team: the lead's harness, the starter team, testing a harness ----
    if (parts[1] === "team") {
      if (req.method === "PUT" && parts[2] === "lead" && parts.length === 3) {
        let body; try { body = JSON.parse(await readBody(req, 8 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
        if (runs.size && [...runs.keys()].some((k) => k.endsWith("|lead"))) return send(res, 409, { code: "running", error: "The team lead is working right now" });
        const r = setLead({ root: ROOT, harness: body?.harness });
        if (r.status !== 200) return send(res, r.status, { code: r.code, error: r.error });
        reloadTeam();
        return send(res, 200, { ok: true, lead: r.lead });
      }
      if (req.method === "POST" && parts[2] === "starter" && parts.length === 3) {
        let body; try { body = JSON.parse(await readBody(req, 8 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
        const h = validateHarness(body?.harness);
        if (h.error) return send(res, 400, { code: h.code, error: h.error });
        let installed = null;   // on Claude Code the starter agents and skills go into the Claude folder (never overwriting yours)
        if (h.kind === "claude") installed = installDefaults({ agentsDir: AGENTS_DIR, skillsDir: SKILLS_DIR, claudeHome: CLAUDE_HOME });
        const r = addStarterTeam({ root: ROOT, harness: h, ids: Array.isArray(body?.ids) ? body.ids : undefined });
        if (r.status !== 200) return send(res, r.status, { code: r.code, error: r.error });
        reloadTeam();
        return send(res, 200, { ok: true, added: r.added, installed });
      }
      return send(res, 404, { error: "not found" });
    }
    if (parts[1] === "harness" && parts[2] === "test" && req.method === "POST" && parts.length === 3) {
      let body; try { body = JSON.parse(await readBody(req, 8 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
      const h = validateHarness(body?.harness);
      if (h.error) return send(res, 400, { code: h.code, error: h.error });
      if (h.kind === "claude") { const c = await claudeInfo(true); return send(res, 200, { ok: !!c.found, claude: c }); }
      if (h.kind === "api") {
        if (!keyIsSet(h.provider)) return send(res, 400, { code: "prov_no_key", error: h.provider.keyEnv });
        try { return send(res, 200, { ok: true, ...(await probeProvider({ provider: h.provider, key: resolveKey(h.provider) })) }); }
        catch (e) { return send(res, 502, { code: e.code || "prov_error", error: redact(e.message, resolveKey(h.provider)) }); }
      }
      const r = await runCli({ cli: h.cli, prompt: "This is a connection test. Reply with the single word OK and nothing else.", cwd: ROOT, timeoutMs: 120000 });
      return send(res, 200, { ok: r.ok, text: r.text.slice(0, 400), code: r.code, notFound: !!r.notFound, timedOut: !!r.timedOut, stderr: r.ok ? "" : r.stderr.slice(-400) });
    }
    if (parts[1] === "agents") {
      if (parts.length === 4 && parts[3] === "skills" && agentIds().includes(parts[2])) {
        if (req.method === "GET") { const g = getAgentSkills(CLAUDE_HOME, parts[2]); return g ? send(res, 200, g) : send(res, 404, { code: "no_agent_file", error: "No agent file for this agent" }); }
        if (req.method === "PUT") {
          let body; try { body = JSON.parse(await readBody(req, 8 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
          const r = setAgentSkills({ claudeHome: CLAUDE_HOME, id: parts[2], skills: body?.skills });
          return r.status === 200 ? send(res, 200, { ok: true, attached: r.attached, changed: r.changed }) : send(res, r.status, { code: r.code, error: r.error });
        }
      }
      if (req.method === "GET" && parts.length === 2) return send(res, 200, { agents: team.agents.map((a) => (a.provider ? { ...a, keySet: keyIsSet(a.provider) } : a)), hidden: hiddenIds(), lead: team.lead, builtins: team.builtins });
      if (req.method === "POST" && parts.length === 2) {
        let body; try { body = JSON.parse(await readBody(req, 32 * 1024)); } catch { return send(res, 400, { error: "bad json" }); }
        const skills = body && Array.isArray(body.skills) ? body.skills : [];
        const r = addAgent({ root: ROOT, claudeHome: CLAUDE_HOME, body });
        if (r.status !== 201) return send(res, r.status, { code: r.code, error: r.error });
        reloadTeam();
        // Skills chosen in the form are attached right away (Claude Code agents only: API agents have no skills).
        let attached = [], skillsError;
        if (skills.length && !r.agent.provider) {
          const s = setAgentSkills({ claudeHome: CLAUDE_HOME, id: r.agent.id, skills });
          if (s.status === 200) attached = s.attached; else skillsError = { code: s.code, error: s.error };
        }
        return send(res, 201, { ok: true, agent: r.agent, wroteFile: r.wroteFile, skills: attached, ...(skillsError ? { skillsError } : {}) });
      }
      if (req.method === "POST" && parts.length === 4 && parts[3] === "restore") {
        const r = restoreAgent({ root: ROOT, id: parts[2] });
        if (r.status !== 200) return send(res, r.status, { code: r.code, error: r.error });
        reloadTeam();
        return send(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && parts.length === 3) {
        if (runs.size && [...runs.keys()].some((k) => k.split("|")[1].replace(/^room:/, "") === parts[2])) return send(res, 409, { code: "running", error: "This agent is working right now" });
        const r = removeAgent({ root: ROOT, claudeHome: CLAUDE_HOME, id: parts[2] });
        if (r.status !== 200) return send(res, r.status, { code: r.code, error: r.error });
        reloadTeam();
        return send(res, 200, { ok: true, deletedFile: r.deletedFile });
      }
      return send(res, 404, { error: "not found" });
    }
    if (parts[1] !== "products") return send(res, 404, { error: "not found" });
    if (parts.length === 2 && req.method === "GET") {
      return send(res, 200, listProducts().map((name) => ({
        name,
        running: [...allTargets().filter((t) => runs.has(`${name}|${t}`)), ...(roomRunning(name).length ? ["room"] : [])],
        status: readIf(path.join(productDir(name), "STATUS.md")).slice(0, 600),
        unread: db.unread(name, ["room", ...allTargets()]),
      })));
    }

    if (parts.length === 2 && req.method === "POST") {
      let body; try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "bad json" }); }
      const r = addProject(ROOT, TEMPLATE, body);
      if (r.status !== 201) return send(res, r.status, { code: r.code, error: r.error });
      return send(res, 201, { ok: true, name: r.name, codePath: r.codePath });
    }

    const product = parts[2];
    if (!isValidProductName(product) || !listProducts().includes(product)) return send(res, 404, { error: "unknown product" });
    const dir = productDir(product);
    const sub = parts[3];

    if (req.method === "GET" && sub === "board") {
      const dailyDir = path.join(dir, "DAILY");
      const dates = fs.existsSync(dailyDir) ? fs.readdirSync(dailyDir).map((f) => f.replace(/\.md$/, "")).filter(isValidDate).sort().reverse() : [];
      return send(res, 200, { board: parseBoard(readIf(path.join(dir, "BOARD.md"))), status: readIf(path.join(dir, "STATUS.md")), context: readIf(path.join(dir, "CONTEXT.md")), dates });
    }
    if (req.method === "GET" && sub === "daily" && isValidDate(parts[4])) {
      return send(res, 200, { text: readIf(path.join(dir, "DAILY", `${parts[4]}.md`)) });
    }
    if (sub === "chat" && isValidChatTarget(parts[4], customIds())) {
      const target = parts[4];
      if (req.method === "GET") {
        const lines = readChat(product, target, 300);
        const agents = target === "room" ? roomRunning(product) : undefined;
        return send(res, 200, { entries: lines, running: target === "room" ? agents.length > 0 : runs.has(`${product}|${target}`), runningAgents: agents });
      }
      if (req.method === "POST") {
        if (hiddenIds().includes(target)) return send(res, 409, { code: "agent_removed", error: "This agent was removed from the team" });
        if (target === "lead" && !team.lead) return send(res, 409, { code: "lead_not_set", error: "The team lead is not set up yet" });
        if (target !== "room" && runs.has(`${product}|${target}`)) return send(res, 409, { error: "already running" });
        let body; try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "bad json" }); }
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.length > 20000) return send(res, 400, { error: "text required (max 20000 chars)" });
        if (target === "room") return send(res, 202, { ok: true, ...roomSend(product, text) });
        startRun(product, target, text);
        return send(res, 202, { ok: true });
      }
    }
    if (req.method === "POST" && sub === "read" && isValidChatTarget(parts[4], customIds())) {
      db.markRead(product, parts[4]);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && sub === "stop" && isValidChatTarget(parts[4], customIds())) {
      if (parts[4] === "room") return send(res, 200, { stopped: killRoom(product) > 0 });
      const r = runs.get(`${product}|${parts[4]}`);
      if (r) stopRun(r);
      return send(res, 200, { stopped: !!r });
    }
    if (req.method === "POST" && sub === "reset" && isValidTarget(parts[4], customIds())) {
      if (runs.has(`${product}|${parts[4]}`)) return send(res, 409, { error: "running" });
      delete state.sessions[`${product}|${parts[4]}`]; if (state.ctx) delete state.ctx[`${product}|${parts[4]}`];
      (state.apiReset ||= {})[`${product}|${parts[4]}`] = new Date().toISOString();   // API-based agents: history before now is not sent again
      saveState();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: "not found" });
  } catch (e) {
    return send(res, 500, { error: "internal error" });
  }
});

// Start a fresh copy of this server (it waits for the port to free up), then exit.
function restartSelf() {
  try { saveState(); } catch {}
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      detached: true, stdio: "ignore", windowsHide: true, cwd: process.cwd(), env: { ...process.env, AGENT_RESTART_WAIT: "1" },
    });
    child.unref();
  } catch (e) { restarting = false; console.error("restart failed:", e.message); return; }
  server.close(); process.exit(0);
}
// After a restart the old process may still hold the port for a moment: retry for up to 20 seconds.
let listenTries = 0;
server.on("error", (e) => {
  if (e.code === "EADDRINUSE" && process.env.AGENT_RESTART_WAIT && listenTries++ < 66) setTimeout(() => server.listen(PORT, "127.0.0.1"), 300);
  else { console.error(e.message); process.exit(1); }
});
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Agent team app: http://127.0.0.1:${PORT}/?t=${TOKEN}`);
    console.log("Open that URL once in your browser (it sets a cookie). Local only; do not share the token.");
    if (tg.cfg) console.log(`Telegram: notifications ${tg.cfg.notify}; tasks from Telegram ${tg.cfg.accept ? "ON (owner chat only)" : "off"}.`);
    startTelegramPolling();
  });
}
