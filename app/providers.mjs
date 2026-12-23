// Model providers other than Claude Code: any server that speaks the OpenAI chat-completions API.
// That covers OpenAI (GPT), Google Gemini (its OpenAI-compatible endpoint), local servers (Ollama, LM Studio,
// llama.cpp) and gateways such as OpenRouter. API keys are never stored: a provider names an ENVIRONMENT VARIABLE.

export const PRESETS = {
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", cloud: true },
  gemini: { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY", cloud: true },
  local: { label: "Local model", baseUrl: "http://localhost:11434/v1", keyEnv: null, cloud: false },
  custom: { label: "Other OpenAI-compatible", baseUrl: "", keyEnv: null, cloud: true },
};
export const ACCESS = ["read-only", "edit"];

const KEY_ENV = /^[A-Z][A-Z0-9_]{1,63}$/;
const FORBIDDEN_KEY_ENV = /^(TELEGRAM_|ANTHROPIC_|AGENT_|CLAUDE_)/;   // secrets that belong to other parts of this app

export function isLoopback(host) { return host === "localhost" || host.endsWith(".localhost") || /^127\./.test(host) || host === "::1" || host === "[::1]"; }
export function isPrivateHost(host) {
  return isLoopback(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) || host.endsWith(".local") || /^f[cd][0-9a-f]{2}:/i.test(host.replace(/^\[|\]$/g, ""));
}

// Validates the provider part of the "add agent" form. Returns { code, error } or the cleaned provider.
export function validateProvider(raw) {
  const bad = (code, error) => ({ code, error });
  const preset = raw?.preset;
  if (!(preset in PRESETS)) return bad("prov_bad_preset", "Unknown provider");
  const P = PRESETS[preset];
  let baseUrl = String(raw?.baseUrl ?? P.baseUrl).trim().replace(/\/+$/, "");
  let u; try { u = new URL(baseUrl); } catch { return bad("prov_bad_url", "The server address is not a valid URL"); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash || baseUrl.length > 200) return bad("prov_bad_url", "The server address must be a plain http or https URL");
  const model = String(raw?.model ?? "").trim();
  if (!/^[\w.:/@-]{1,100}$/.test(model)) return bad("prov_bad_model", "Model: the model name, up to 100 characters (letters, digits and . : / @ - _)");
  let keyEnv = raw?.keyEnv === undefined || raw?.keyEnv === null || raw?.keyEnv === "" ? (P.keyEnv || null) : String(raw.keyEnv).trim();
  if (preset === "local" && (raw?.keyEnv === undefined || raw?.keyEnv === "")) keyEnv = null;
  if (keyEnv && (!KEY_ENV.test(keyEnv) || FORBIDDEN_KEY_ENV.test(keyEnv))) return bad("prov_bad_key_env", "The API key variable must be an UPPER_CASE environment variable name, and not one this app uses for something else");
  const host = u.hostname.toLowerCase();
  if (keyEnv && u.protocol === "http:" && !isPrivateHost(host)) return bad("prov_insecure", "An API key may only be sent over https (plain http is allowed only on this computer or your local network)");
  const access = raw?.access ?? "read-only";
  if (!ACCESS.includes(access)) return bad("prov_bad_access", "Unknown access level");
  return { type: "openai-compatible", preset, baseUrl, model, keyEnv, access };
}

export const keyIsSet = (p, env = process.env) => !p.keyEnv || !!env[p.keyEnv];
export const resolveKey = (p, env = process.env) => (p.keyEnv ? String(env[p.keyEnv] || "") : "");
export const redact = (text, key) => (key ? String(text).split(key).join("***") : String(text));
export const providerLabel = (p) => `${PRESETS[p.preset]?.label || p.preset}: ${p.model}`;
