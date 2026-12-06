// Codex's TUI, with OpenRouter as a custom model provider. The hooks are
// hooks/codex-hooks.json, installed as $CODEX_HOME/hooks.json.

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPENROUTER_BASE, packageBin, REPO_ROOT } from "../lib/harness.mjs";
import { KEY } from "../lib/tui.mjs";

/** The Codex binary: E2E_CODEX_BIN, else @openai/codex (npm dev dependency). */
function codexBin() {
  return process.env.E2E_CODEX_BIN || packageBin("@openai/codex", "codex");
}

const toml = (s) => JSON.stringify(s); // TOML basic strings accept JSON escapes.

export default {
  name: "codex",
  title: "Codex",

  skip() {
    try {
      codexBin();
      return null;
    } catch {
      return "run `npm install` in test/e2e first";
    }
  },

  setup({ harness, model, apiKey }) {
    const codexHome = join(harness.home, ".codex");
    mkdirSync(codexHome, { recursive: true });
    const wireApi = process.env.E2E_CODEX_WIRE_API || "responses";
    writeFileSync(
      join(codexHome, "config.toml"),
      [
        `model = ${toml(model)}`,
        `model_provider = "openrouter"`,
        // The model may ask for approval; the rules below make the test
        // commands always ask. ("untrusted" is no longer accepted.)
        `approval_policy = "on-request"`,
        `sandbox_mode = "workspace-write"`,
        `check_for_update_on_startup = false`,
        "",
        `[model_providers.openrouter]`,
        `name = "OpenRouter"`,
        `base_url = ${toml(`${OPENROUTER_BASE}/v1`)}`,
        `env_key = "OPENROUTER_API_KEY"`,
        `wire_api = ${toml(wireApi)}`,
        "",
        `[projects.${toml(harness.workdir)}]`,
        `trust_level = "trusted"`,
        "",
      ].join("\n"),
    );
    // Exec-policy rules: the commands the scenarios run always need approval.
    mkdirSync(join(codexHome, "rules"), { recursive: true });
    writeFileSync(
      join(codexHome, "rules", "default.rules"),
      ['prefix_rule(pattern = ["touch"], decision = "prompt")', 'prefix_rule(pattern = ["node"], decision = "prompt")', ""].join("\n"),
    );
    copyFileSync(join(REPO_ROOT, "hooks", "codex-hooks.json"), join(codexHome, "hooks.json"));

    const env = harness.baseEnv();
    Object.assign(env, { CODEX_HOME: codexHome, OPENROUTER_API_KEY: apiKey, NO_BROWSER: "1" });
    // Without --no-daemon the TUI starts a background app-server that
    // outlives the test (and needs `ps`).
    return { command: codexBin(), args: ["--no-daemon"], env };
  },

  // New hooks are untrusted until a user reviews them, as the README warns
  // users. Trust them as a user would; Codex remembers it for resume and fork.
  async afterSpawn(h) {
    if (/Hooks need review/.test(h.screen())) {
      await h.press([KEY.DOWN, KEY.ENTER], "Trust all and continue");
    }
  },

  ready: /\? for shortcuts/,
  startup: false, // No SessionStart hook (README "Known limitations").
  // The approval dialog's only "No" is Esc, which the Esc scenarios cover.
  keys: { approve: KEY.ENTER, deny: null, answer: KEY.ENTER },
  // request_user_input only blocks in Plan mode, which Shift+Tab turns on.
  questionMode: [KEY.SHIFT_TAB],
  questionPrompt:
    "Use the request_user_input tool to ask me which color I prefer, with exactly three options: red, yellow, green. Do not write anything else.",
  // No hook runs on approval (README "Known limitations").
  approvedCommandStaysYellow: true,
  // Printed on exit: "codex resume <id>".
  sessionIdFromExit: /codex resume ([0-9a-f-]{36})/,
  resumeArgs: (id) => ["resume", id],
  forkArgs: (id) => ["fork", id],
  // /compact runs PreCompact (red), then PostCompact with trigger "manual" (green).
  compactRed: true,
  // /clear starts a new chat without any hook; the lamp stays as it was.
  clearRestarts: false,
};
