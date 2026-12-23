// End to end without Claude Code: a fresh install starts empty, the team lead and a starter agent are set up on a
// command-line harness (a fake agent CLI), and a task goes lead -> developer -> back to the lead.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// The fake agent CLI: it reads its prompt from stdin and answers by role, like a real agent would.
const FAKE = path.join(tmp("flow-cli-"), "agent.mjs");
fs.writeFileSync(FAKE, `import fs from "node:fs";
const p = fs.readFileSync(0, "utf8");
if (p.includes("[Reports from the team")) console.log("SUMMARY: " + (p.includes("DEV-DONE") ? "the developer finished" : "no report"));
else if (p.includes('You are "Team lead"')) console.log("Plan ready." + (p.includes("@developer (Developer)") ? "\\n@developer: build the hello page" : ""));
else if (p.includes('You are "Developer"')) console.log("DEV-DONE " + p.trim().split("\\n").pop());
else console.log("OK");`);
const CLI = { kind: "cli", cli: { preset: "custom", command: process.execPath, args: [FAKE] } };

const PORT = 4396; process.env.PORT = String(PORT);
const DATA = tmp("flow-data-"), ROOT = tmp("flow-root-"), CH = tmp("flow-claude-");
Object.assign(process.env, { AGENT_APP_DATA: DATA, AGENT_TEAM_ROOT: ROOT, CLAUDE_HOME: CH, AGENT_TEAM_LANG: "en", CLAUDE_BIN: path.join(ROOT, "no-claude-here") });
const TPL = path.join(ROOT, "_template"); fs.mkdirSync(path.join(TPL, "DAILY"), { recursive: true });
fs.writeFileSync(path.join(TPL, "CLAUDE.md"), "# Team lead for {{NAME}}\n"); fs.writeFileSync(path.join(TPL, "CONTEXT.md"), "- **Code path:** {{CODE_PATH}}\n"); fs.writeFileSync(path.join(TPL, "BOARD.md"), "# board\n");
process.env.AGENT_TEMPLATE_DIR = TPL;
const { server } = await import("./server.mjs");
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
test.after(() => { server.close(); setTimeout(() => process.exit(0), 500); });   // let the reporter print the last result first
const token = fs.readFileSync(path.join(DATA, "token.txt"), "utf8").trim();
const call = (method, p, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { host: `127.0.0.1:${PORT}`, cookie: `at=${token}`, ...(body ? { "content-type": "application/json" } : {}) } }, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve({ status: res.statusCode, json: () => JSON.parse(d) })); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 80)); } };
const chat = async (t) => (await call("GET", `/api/products/demo/chat/${t}`)).json();
const texts = (c) => c.entries.filter((e) => e.ev && e.ev.kind === "text").map((e) => e.ev.text);

test("a fresh install is empty: no team lead, no agents, no Claude Code needed", async () => {
  const a = (await call("GET", "/api/agents")).json();
  assert.equal(a.lead, null); assert.deepEqual(a.agents, []); assert.equal(a.hidden.length, 7);
  const s = (await call("GET", "/api/setup")).json();
  assert.equal(s.lead, null); assert.equal(s.teamSize, 0); assert.equal(s.claude.found, false);
  assert.equal((await call("POST", "/api/products", { name: "demo" })).status, 201);
  const r = await call("POST", "/api/products/demo/chat/lead", { text: "hi" });
  assert.equal(r.status, 409); assert.equal(r.json().code, "lead_not_set");
});

test("test a harness: a working command, a missing one, and settings that are refused", async () => {
  const ok = (await call("POST", "/api/harness/test", { harness: CLI })).json();
  assert.equal(ok.ok, true); assert.equal(ok.text, "OK");
  const missing = (await call("POST", "/api/harness/test", { harness: { kind: "cli", cli: { preset: "custom", command: "no-such-agent-cli-xyz" } } })).json();
  assert.equal(missing.ok, false); assert.equal(missing.notFound, true);
  assert.equal((await call("POST", "/api/harness/test", { harness: { kind: "cli", cli: { preset: "custom", command: "calc & whoami" } } })).status, 400);
  assert.equal((await call("POST", "/api/harness/test", { harness: { kind: "claude" } })).json().ok, false, "no Claude Code on this machine");
});

test("the lead and the starter team on a command line; the lead hands work to the developer and gets the report back", async () => {
  assert.equal((await call("PUT", "/api/team/lead", { harness: CLI })).status, 200);
  const st = await call("POST", "/api/team/starter", { harness: CLI, ids: ["developer"] });
  assert.equal(st.status, 200); assert.deepEqual(st.json().added, ["developer"]); assert.equal(st.json().installed, null, "nothing goes to a Claude folder");
  assert.equal(fs.existsSync(path.join(CH, "agents")), false);
  const a = (await call("GET", "/api/agents")).json();
  assert.equal(a.lead.kind, "cli"); assert.equal(a.builtins.developer.cli.command, process.execPath); assert.ok(!a.hidden.includes("developer"));
  assert.ok("developer" in (await call("GET", "/api/mentions")).json().aliases);

  assert.equal((await call("POST", "/api/products/demo/chat/lead", { text: "Make a hello page" })).status, 202);
  const lead = await until(async () => { const c = await chat("lead"); return !c.running && texts(c).some((t) => t.startsWith("SUMMARY")) ? c : null; });
  const t = texts(lead);
  assert.ok(t[0].startsWith("Plan ready.\n@developer: build the hello page"), t[0]);
  assert.equal(t.at(-1), "SUMMARY: the developer finished");
  assert.ok(lead.entries.some((e) => e.ev && e.ev.kind === "notice" && e.ev.text.includes("@developer")), "the lead's chat says who got work");
  assert.ok(lead.entries.some((e) => e.role === "user" && e.via === "team"), "the reports come back as a message from the team");
  const dev = await chat("developer");
  assert.equal(dev.entries.find((e) => e.role === "user").via, "lead", "the developer's chat shows the brief came from the lead");
  assert.ok(texts(dev)[0].startsWith("DEV-DONE"), texts(dev)[0]);
});
