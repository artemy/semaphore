// Claude Code's TUI, with OpenRouter's Anthropic-compatible endpoint. The repo
// itself is loaded with --plugin-dir, so the test covers the real plugin
// packaging (.claude-plugin/ + hooks/hooks.json).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPENROUTER_BASE, packageBin, REPO_ROOT } from "../lib/harness.mjs";
import { KEY } from "../lib/tui.mjs";

/** The Claude Code binary: E2E_CLAUDE_EXECUTABLE, else @anthropic-ai/claude-code (npm dev dependency). */
function claudeBin() {
  return process.env.E2E_CLAUDE_EXECUTABLE || packageBin("@anthropic-ai/claude-code", "claude");
}

export default {
  name: "claude",
  title: "Claude Code",

  skip() {
    try {
      claudeBin();
      return null;
    } catch {
      return "run `npm install` in test/e2e first";
    }
  },

  setup({ harness, model, apiKey }) {
    const configDir = join(harness.home, ".claude");
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(harness.workdir, ".claude"), { recursive: true });
    // Ask before every non-read-only tool.
    writeFileSync(
      join(harness.workdir, ".claude", "settings.json"),
      JSON.stringify({ permissions: { defaultMode: "default" } }, null, 2),
    );
    // Skip the first-run screens (onboarding, theme, folder trust).
    writeFileSync(
      join(configDir, ".claude.json"),
      JSON.stringify({
        hasCompletedOnboarding: true,
        theme: "dark",
        projects: { [harness.workdir]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      }),
    );

    const env = harness.baseEnv();
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: configDir,
      ANTHROPIC_BASE_URL: OPENROUTER_BASE, // Claude Code appends /v1/messages.
      ANTHROPIC_AUTH_TOKEN: apiKey,
      ANTHROPIC_API_KEY: "", // OpenRouter's guide: must be explicitly empty.
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_FABLE_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    return { command: claudeBin(), args: ["--plugin-dir", REPO_ROOT], env };
  },

  ready: /\? for shortcuts/,
  startup: true, // SessionStart: boot, then green.
  // denyWithFeedback: highlight "4. No", then Tab ("Tab to amend") opens a
  // text field for the feedback.
  keys: { approve: KEY.ENTER, deny: "4", denyWithFeedback: [KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.TAB], answer: KEY.ENTER },
  // A `Notification` (permission_prompt) once a prompt has waited about 6 s.
  permissionNotificationAfterMs: 6000,
  questionPrompt:
    "Use the AskUserQuestion tool to ask me which color I prefer, with exactly three options: red, yellow, green. Do not write anything else.",
  // No hook runs on approval (README "Known limitations").
  approvedCommandStaysYellow: true,
  // /compact runs PreCompact (red), then PostCompact with trigger "manual" (green).
  compactRed: true,
  // Printed on exit: "claude --plugin-dir … --resume <id>".
  sessionIdFromExit: /--resume ([0-9a-f-]{36})/,
  resumeArgs: (id) => ["--resume", id],
  forkArgs: (id) => ["--resume", id, "--fork-session"],
  // /clear ends the session and starts a new one: off, boot, green.
  clearRestarts: true,
};
