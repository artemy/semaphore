// OpenCode 2.x's TUI, with OpenRouter as an OpenAI-compatible provider. The
// plugin (server half index.js, TUI half tui.js) is copied into a temporary
// OPENCODE_CONFIG_DIR.

import { execFile } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { OPENROUTER_BASE, packageBin, REPO_ROOT } from "../lib/harness.mjs";
import { KEY } from "../lib/tui.mjs";

const execFileAsync = promisify(execFile);

/** The OpenCode binary: E2E_OPENCODE_BIN, else @opencode/cli (npm dev dependency). */
function opencodeBin() {
  return process.env.E2E_OPENCODE_BIN || packageBin("@opencode/cli", "opencode");
}

export default {
  name: "opencode",
  title: "OpenCode",

  skip() {
    try {
      opencodeBin();
      return null;
    } catch {
      return "run `npm install` in test/e2e first";
    }
  },

  setup({ harness, model, apiKey }) {
    const configDir = join(harness.home, ".config", "opencode");
    mkdirSync(join(configDir, "plugins"), { recursive: true });
    cpSync(join(REPO_ROOT, ".opencode", "plugins", "semaphore"), join(configDir, "plugins", "semaphore"), {
      recursive: true,
    });
    writeFileSync(
      join(configDir, "opencode.json"),
      JSON.stringify(
        {
          update: "disable",
          model: `e2e/${model}`,
          // Ask before every shell command.
          permissions: [{ action: "shell", resource: "*", effect: "ask" }],
          providers: {
            e2e: {
              name: "OpenRouter (e2e)",
              package: "aisdk:@ai-sdk/openai-compatible",
              settings: { apiKey, baseURL: `${OPENROUTER_BASE}/v1` },
              models: {
                [model]: {
                  name: model,
                  capabilities: { tools: true, input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 8_000 },
                },
              },
            },
          },
        },
        null,
        2,
      ),
    );

    const env = harness.baseEnv();
    Object.assign(env, {
      OPENCODE_CONFIG_DIR: configDir,
      OPENCODE_DB: join(harness.home, "opencode.db"),
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_MODELS_FETCH: "true",
      OPENCODE_DISABLE_FILEWATCHER: "true",
    });
    return { command: opencodeBin(), args: [], env };
  },

  // The TUI talks to a shared background server, which outlives it, as for a
  // real user. Stop it, so that no process is left behind.
  async teardown(h, launch) {
    await execFileAsync(launch.command, ["service", "stop"], { env: launch.env, cwd: h.workdir, timeout: 30_000 }).catch(() => {});
  },

  ready: /ctrl\+p commands/,
  startup: true, // The server plugin's setup() plays boot; tui.js sets green.
  // interrupt: a running turn needs Esc twice ("esc again to interrupt").
  keys: { approve: KEY.ENTER, deny: [KEY.RIGHT, KEY.RIGHT, KEY.ENTER], answer: KEY.ENTER, interrupt: [KEY.ESC, KEY.ESC] },
  questionPrompt:
    "Use your question tool to ask me which color I prefer, with exactly three options: red, yellow, green. Do not write anything else.",
  // No /compact: "Compact session" is ctrl+x c. It runs as a turn.
  compactKeys: [KEY.CTRL_X, "c"],
  // Nothing is printed on exit; the newest session with messages is it.
  async sessionIdAfterExit(h, launch) {
    const { stdout } = await execFileAsync(launch.command, ["session", "list", "-n", "1"], {
      env: launch.env,
      cwd: h.workdir,
      timeout: 30_000,
    });
    return stdout.match(/^(ses_\S+)/m)?.[1];
  },
  resumeArgs: (id) => ["--session", id],
  // The background server is still up from the first TUI, so the server
  // plugin's setup() (boot) doesn't run again; tui.js sets green.
  resumeBoots: false,
  // No fork command in the TUI.
  clearRestarts: false,
};
