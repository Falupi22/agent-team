import test from "node:test";
import assert from "node:assert/strict";
import { validateProvider, keyIsSet, resolveKey, redact, isPrivateHost, PRESETS } from "./providers.mjs";

const ok = (o) => { const r = validateProvider(o); assert.equal(r.error, undefined, JSON.stringify(r)); return r; };
const code = (o) => validateProvider(o).code;

test("presets give sensible defaults and keep keys out of the config (only a variable NAME)", () => {
  const o = ok({ preset: "openai", model: "gpt-4o-mini" });
  assert.deepEqual(o, { type: "openai-compatible", preset: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", keyEnv: "OPENAI_API_KEY", access: "read-only" });
  assert.equal(ok({ preset: "gemini", model: "gemini-2.0-flash" }).baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  const l = ok({ preset: "local", model: "llama3.1:8b", access: "edit" });
  assert.equal(l.keyEnv, null); assert.equal(l.baseUrl, "http://localhost:11434/v1"); assert.equal(l.access, "edit");
  assert.equal(ok({ preset: "custom", baseUrl: "https://openrouter.ai/api/v1/", model: "vendor/model-x", keyEnv: "OPENROUTER_API_KEY" }).baseUrl, "https://openrouter.ai/api/v1", "trailing slash removed");
  assert.equal(ok({ preset: "local", baseUrl: "http://192.168.1.20:1234/v1", model: "m" }).keyEnv, null, "LAN servers over http are fine without a key");
});

test("bad input is rejected with a code", () => {
  assert.equal(code({ preset: "nope", model: "m" }), "prov_bad_preset");
  assert.equal(code({ preset: "openai", model: "" }), "prov_bad_model");
  assert.equal(code({ preset: "openai", model: "bad model name" }), "prov_bad_model");
  assert.equal(code({ preset: "openai", model: "x".repeat(101) }), "prov_bad_model");
  assert.equal(code({ preset: "custom", baseUrl: "not a url", model: "m" }), "prov_bad_url");
  assert.equal(code({ preset: "custom", baseUrl: "file:///etc/passwd", model: "m" }), "prov_bad_url");
  assert.equal(code({ preset: "custom", baseUrl: "https://user:pw@example.com/v1", model: "m" }), "prov_bad_url", "no credentials inside the URL");
  assert.equal(code({ preset: "custom", baseUrl: "https://example.com/v1?x=1", model: "m" }), "prov_bad_url");
  assert.equal(code({ preset: "openai", model: "m", access: "root" }), "prov_bad_access");
});

test("the API key variable: a plain UPPER_CASE name, never one the app itself uses; no keys over plain http to the internet", () => {
  for (const bad of ["lower_case", "HAS SPACE", "1KEY", "A", "X".repeat(70), "TELEGRAM_BOT_TOKEN", "ANTHROPIC_API_KEY", "AGENT_APP_DATA", "CLAUDE_HOME"])
    assert.equal(code({ preset: "custom", baseUrl: "https://example.com/v1", model: "m", keyEnv: bad }), "prov_bad_key_env", bad);
  assert.equal(code({ preset: "custom", baseUrl: "http://example.com/v1", model: "m", keyEnv: "MY_KEY" }), "prov_insecure");
  assert.equal(code({ preset: "custom", baseUrl: "http://203.0.113.5/v1", model: "m", keyEnv: "MY_KEY" }), "prov_insecure");
  ok({ preset: "custom", baseUrl: "http://localhost:8080/v1", model: "m", keyEnv: "MY_KEY" });
  ok({ preset: "custom", baseUrl: "http://10.0.0.5:8080/v1", model: "m", keyEnv: "MY_KEY" });
  ok({ preset: "custom", baseUrl: "http://example.com/v1", model: "m" });   // no key, so nothing secret is sent
  for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.9", "172.16.0.1", "172.31.255.1", "my-pc.local", "[::1]"]) assert.ok(isPrivateHost(h), h);
  for (const h of ["example.com", "172.32.0.1", "8.8.8.8", "192.169.0.1"]) assert.ok(!isPrivateHost(h), h);
});

test("key helpers read the environment at call time and never echo the key", () => {
  const p = { keyEnv: "MY_TEST_KEY" };
  assert.equal(keyIsSet(p, {}), false); assert.equal(keyIsSet(p, { MY_TEST_KEY: "s3cret" }), true);
  assert.equal(keyIsSet({ keyEnv: null }, {}), true, "no key needed");
  assert.equal(resolveKey(p, { MY_TEST_KEY: "s3cret" }), "s3cret"); assert.equal(resolveKey({ keyEnv: null }, {}), "");
  assert.equal(redact("Bearer s3cret failed for s3cret", "s3cret"), "Bearer *** failed for ***"); assert.equal(redact("x", ""), "x");
  assert.ok(PRESETS.openai.cloud && PRESETS.gemini.cloud && !PRESETS.local.cloud);
});
