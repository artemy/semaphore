// Settings for the e2e run, all from environment variables.

// E2E_OPENROUTER_BASE points every agent at another OpenRouter-compatible
// endpoint, e.g. a local proxy for debugging.
export const OPENROUTER_BASE = (process.env.E2E_OPENROUTER_BASE || "https://openrouter.ai/api").replace(/\/+$/, "");

const AGENTS = ["antigravity", "claude", "codex", "copilot", "opencode"];

function list(value) {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env = process.env) {
  const agents = list(env.E2E_AGENTS);
  for (const a of agents) {
    if (!AGENTS.includes(a)) throw new Error(`E2E_AGENTS: unknown agent "${a}" (known: ${AGENTS.join(", ")})`);
  }
  return {
    apiKey: env.OPENROUTER_API_KEY ?? "",
    // One model for every agent, unless E2E_MODEL_<AGENT> overrides it.
    model: (agent) => env[`E2E_MODEL_${agent.toUpperCase()}`] || env.E2E_MODEL || "",
    agents: agents.length > 0 ? agents : AGENTS,
    // How long the client keeps a permission prompt or question open before
    // answering. Hooks run as separate processes, so an instant answer can
    // beat the hook that turns the lamp yellow.
    holdMs: Number(env.E2E_HOLD_MS || 2500),
    // A real model sometimes ignores the instruction to call a tool. The
    // scenario is then retried, up to this many extra attempts.
    retries: Number(env.E2E_RETRIES || 2),
    turnTimeoutMs: Number(env.E2E_TURN_TIMEOUT_MS || 120_000),
    keepTmp: env.E2E_KEEP_TMP === "1",
  };
}
