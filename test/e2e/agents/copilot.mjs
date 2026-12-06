// GitHub Copilot CLI's TUI, with OpenRouter as a BYOK provider and no GitHub
// login. The plugin in plugins/copilot-cli is installed into a temporary
// COPILOT_HOME, so the real packaging is tested.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPENROUTER_BASE, packageBin, REPO_ROOT } from "../lib/harness.mjs";
import { KEY } from "../lib/tui.mjs";

/** The Copilot binary: E2E_COPILOT_BIN, else @github/copilot (npm dev dependency). */
function copilotBin() {
  return process.env.E2E_COPILOT_BIN || packageBin("@github/copilot", "copilot");
}

export default {
  name: "copilot",
  title: "GitHub Copilot CLI",

  skip() {
    try {
      copilotBin();
      return null;
    } catch {
      return "run `npm install` in test/e2e first";
    }
  },

  setup({ harness, model, apiKey }) {
    const copilotHome = join(harness.home, ".copilot");
    mkdirSync(copilotHome, { recursive: true });
    const env = harness.baseEnv();
    Object.assign(env, {
      COPILOT_HOME: copilotHome,
      COPILOT_PROVIDER_BASE_URL: `${OPENROUTER_BASE}/v1`,
      COPILOT_PROVIDER_TYPE: "openai",
      COPILOT_PROVIDER_API_KEY: apiKey,
      COPILOT_PROVIDER_WIRE_API: process.env.E2E_COPILOT_WIRE_API || "completions",
      COPILOT_MODEL: model,
      COPILOT_OFFLINE: "true",
      COPILOT_AUTO_UPDATE: "false",
      // A login shell could put the real `semaphore` ahead of the fake one.
      COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
    });

    const bin = copilotBin();
    const [command, prefix] = bin.endsWith(".js") ? [process.execPath, [bin]] : [bin, []];
    execFileSync(command, [...prefix, "plugin", "install", join(REPO_ROOT, "plugins", "copilot-cli")], {
      env,
      cwd: harness.workdir,
      stdio: "pipe",
      timeout: 60_000,
    });
    harness.lamp.mark("copilot plugin installed");

    // Skip the folder-trust dialog. config.json is managed by Copilot and
    // starts with // comments; keep what `plugin install` wrote there.
    const file = join(copilotHome, "config.json");
    const json = JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
    json.trusted_folders = [harness.workdir];
    writeFileSync(file, JSON.stringify(json, null, 2));
    return { command, args: prefix, env };
  },

  ready: /\? help/,
  startup: false, // The plugin doesn't use sessionStart (README "Known limitations").
  // deny: 3. "No, and tell Copilot what to do differently", with no text,
  // which cancels the turn. denyWithFeedback: the same option, then text, which
  // runs userPromptSubmitted (red).
  // interrupt: Esc doesn't stop a running turn; Ctrl+C does ("ctrl+c interrupt").
  keys: { approve: KEY.ENTER, deny: [KEY.DOWN, KEY.DOWN, KEY.ENTER], denyWithFeedback: [KEY.DOWN, KEY.DOWN, KEY.ENTER], answer: KEY.ENTER, interrupt: KEY.CTRL_C },
  // A `notification` (permission_prompt) right after the permission request.
  permissionNotificationAfterMs: 0,
  questionPrompt:
    "Use your ask_user tool to ask me which color I prefer, with exactly three choices: red, yellow, green. Do not write anything else.",
  // No hook runs on approval (README "Known limitations").
  approvedCommandStaysYellow: true,
  // Printed on exit: "Resume  copilot --resume=<id>".
  sessionIdFromExit: /copilot --resume=([0-9a-f-]{36})/,
  resumeArgs: (id) => [`--resume=${id}`],
  // No fork flag: /fork inside the resumed session.
  forkCommand: "/fork",
  // /clear ends the session (sessionEnd) and starts a new one, without a
  // session-start hook.
  clearRestarts: false,
};
