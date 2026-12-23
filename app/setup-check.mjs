// What the first-run tutorial shows: is Claude Code installed and logged in? Only yes/no facts leave this module:
// never the account email, organization or any token.
import { execFile } from "node:child_process";

export const makeRunner = (bin, env) => (args) => new Promise((resolve) => {
  execFile(bin, args, { timeout: 10000, windowsHide: true, env, maxBuffer: 1 << 20 }, (err, stdout) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout || "") }));
});

// run(args) -> { code, stdout }
export async function claudeStatus(run) {
  const v = await run(["--version"]);
  if (v.code !== 0) return { found: false };
  const version = (/\d+\.\d+\.\d+/.exec(v.stdout) || [])[0] || null;
  let loggedIn = null, method = null;
  try {
    const j = JSON.parse((await run(["auth", "status"])).stdout);
    loggedIn = j.loggedIn === true;
    method = typeof j.authMethod === "string" ? j.authMethod.replace(/[^\w.-]/g, "").slice(0, 30) || null : null;
  } catch { /* older versions, or not JSON: unknown */ }
  return { found: true, version, loggedIn, method };
}
