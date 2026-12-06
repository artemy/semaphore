// Antigravity CLI's TUI (`agy`). It only talks to Gemini, so it runs in
// Gemini API key mode with GOOGLE_GEMINI_BASE_URL pointing at a local bridge
// that forwards to OpenRouter (lib/gemini-bridge.mjs). The plugin in
// plugins/semaphore-hooks is installed with `agy plugin install`.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GeminiBridge } from "../lib/gemini-bridge.mjs";
import { REPO_ROOT } from "../lib/harness.mjs";
import { KEY } from "../lib/tui.mjs";
import { BINARY } from "../scripts/fetch-antigravity.mjs";

/** The agy binary: E2E_ANTIGRAVITY_BIN, else the pinned download (scripts/fetch-antigravity.mjs). */
function agyBin() {
  return process.env.E2E_ANTIGRAVITY_BIN || BINARY;
}

export default {
  name: "antigravity",
  title: "Antigravity CLI",

  skip() {
    return existsSync(agyBin()) ? null : "run `npm install` in test/e2e first (it downloads the Antigravity CLI)";
  },

  async setup({ harness, model, apiKey }) {
    const bridge = new GeminiBridge({
      apiKey,
      model,
      logFile: join(harness.root, "bridge.log"),
      verbose: harness.config.keepTmp,
    });
    const baseUrl = await bridge.start();

    // API key mode, the test folder trusted and onboarding done (color
    // scheme, terms with data collection opted out), so the TUI opens at the
    // prompt.
    const dir = join(harness.home, ".gemini", "antigravity-cli");
    mkdirSync(join(dir, "cache"), { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ modelProvider: "gemini", trustedWorkspaces: [harness.workdir] }, null, 2));
    writeFileSync(
      join(dir, "cache", "onboarding.json"),
      JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true }),
    );

    const env = harness.baseEnv();
    Object.assign(env, {
      GEMINI_API_KEY: "e2e", // Not checked by the bridge.
      GOOGLE_GEMINI_BASE_URL: baseUrl,
      // It would otherwise update itself in the background at the first start.
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
    execFileSync(agyBin(), ["plugin", "install", join(REPO_ROOT, "plugins", "semaphore-hooks")], {
      env,
      cwd: harness.workdir,
      stdio: "pipe",
      timeout: 60_000,
    });
    harness.lamp.mark("antigravity plugin installed");
    return { command: agyBin(), args: [], env, bridge };
  },

  async teardown(h, launch) {
    await launch.bridge.close();
  },

  ready: /\? for shortcuts/,
  // The plugin has no session-start or session-end hook (README "Known
  // limitations"): no boot, and the lamp stays as it was on exit.
  startup: false,
  sessionEnd: false,
  // deny: "4. No, cancel".
  // denyWithFeedback: highlight "4. No, cancel", then Tab ("tab Amend").
  keys: { approve: KEY.ENTER, deny: [KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.ENTER], denyWithFeedback: [KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.TAB], answer: KEY.ENTER },
  questionPrompt:
    "Use your ask_question tool to ask me which color I prefer, with exactly three options: red, yellow, green. Do not write anything else.",
  // Yellow comes from PreToolUse, and nothing runs on approval (README
  // "Known limitations").
  approvedCommandStaysYellow: true,
  // /compact calls the model like a turn: PreInvocation (red), then Stop (green).
  compactRed: true,
  // Printed on exit: "agy --conversation=<id>".
  sessionIdFromExit: /--conversation=([0-9a-f-]{36})/,
  resumeArgs: (id) => [`--conversation=${id}`],
  // No fork flag: /fork inside the resumed session.
  forkCommand: "/fork",
  // /clear starts a new conversation without any hook.
  clearRestarts: false,
};
