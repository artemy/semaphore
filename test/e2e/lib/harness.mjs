// Shared pieces of the e2e tests: lamp states, errors, paths and the
// isolated environment every agent runs in.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export { OPENROUTER_BASE } from "./config.mjs";

export const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");

const require = createRequire(import.meta.url);

/** Absolute path of an npm package's bin script (packages' exports maps hide dist/). */
export function packageBin(pkg, name) {
  const manifest = require.resolve(`${pkg}/package.json`);
  const { bin } = JSON.parse(readFileSync(manifest, "utf8"));
  const rel = typeof bin === "string" ? bin : bin[name];
  return join(manifest, "..", rel);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the fake lamp logs for each state (`--soft` removed). */
export const LAMP = {
  RED: "red on",
  GREEN: "green on",
  YELLOW: "yellow blink 500",
  OFF: "off",
  BOOT: "boot",
};

/** Raised when the model did not do what the scenario needs (no tool call, etc.). */
export class Inconclusive extends Error {}

/** Raised when an operation did not finish in time. */
export class TurnTimeout extends Error {}

/** The parent environment, with `binDir` (the fake lamp) first on PATH and an isolated HOME. */
export function isolatedEnv({ home, binDir }) {
  const env = { ...process.env };
  // Never leak the outer agent's session into the child (when the tests
  // themselves run inside Claude Code, Codex, ...).
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_CODE_|CODEX_|COPILOT_|OPENCODE_|AGY_|ANTIGRAVITY_)/.test(k)) delete env[k];
  }
  delete env.ANTHROPIC_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_GEMINI_BASE_URL;
  env.PATH = `${binDir}:${process.env.PATH}`;
  env.HOME = home;
  env.USERPROFILE = home;
  env.XDG_CONFIG_HOME = join(home, ".config");
  env.XDG_DATA_HOME = join(home, ".local/share");
  env.XDG_STATE_HOME = join(home, ".local/state");
  env.XDG_CACHE_HOME = join(home, ".cache");
  return env;
}
