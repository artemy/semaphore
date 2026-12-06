# Hook end-to-end tests

These tests check that each agent integration drives the lamp correctly, with no lamp and no person at the keyboard.

How it works:

- Each agent's **real terminal UI** runs in a pseudo-terminal (`@lydell/node-pty`, which ships prebuilt binaries, so no compiler is needed). The test types prompts and presses keys as a person would: approve, deny, Esc, slash commands, resume and fork.
- A **fake `semaphore`** goes first on `PATH`. It logs every hook call to a timeline, next to the test's own markers.
- **The lamp timeline is the sync signal**, the same for every agent: a permission prompt is open when the lamp blinks yellow, and a turn has ended when it is back to green after red. The test then waits a moment, as a person would, and presses the next key.
- **The screen** is kept in a headless xterm. It is used to know when the TUI takes input (each profile's `ready` pattern) and to get past startup dialogs, and it is printed when a test fails.
- Every agent uses a **real model through [OpenRouter](https://openrouter.ai)**, so pick a cheap one. Antigravity CLI only talks to the Gemini API, so it goes through a local bridge (`lib/gemini-bridge.mjs`) that translates Gemini `streamGenerateContent` requests to OpenRouter chat completions.
- Each agent runs with a temporary `HOME` and config directory. The repo's own hooks or plugin are installed there, so your real agent setup is never read or changed.

## Running

```shell
cd test/e2e
npm install
export OPENROUTER_API_KEY=sk-or-...
export E2E_MODEL=deepseek/deepseek-v4.1-flash   # any OpenRouter model with tool calling
npm test
```

`npm install` also downloads the Antigravity CLI, which is not on npm: `scripts/fetch-antigravity.mjs` pins a release, checks its sha512 and puts it in `.bin/` (git-ignored). If that fails, the Antigravity tests skip.

From the repo root, `npm run test:e2e` does the same. A full run takes about 8 minutes.

| Variable | Default | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | (required) | Your OpenRouter key. |
| `E2E_MODEL` | (required) | OpenRouter model ID for every agent. |
| `E2E_MODEL_<AGENT>` | `E2E_MODEL` | Model for one agent, for example `E2E_MODEL_CODEX`. |
| `E2E_AGENTS` | all | Comma-separated: `antigravity`, `claude`, `codex`, `copilot`, `opencode`. |
| `E2E_HOLD_MS` | `2500` | How long the test keeps a prompt or question open before answering. |
| `E2E_RETRIES` | `2` | Extra attempts when the model doesn't call the tool it was told to. |
| `E2E_TURN_TIMEOUT_MS` | `120000` | Timeout for one turn. |
| `E2E_KEEP_TMP` | | Set to `1` to keep each agent's temp dir, with `lamp.log`: the timeline, including a summary of the JSON each hook received, such as `hook_event_name` and `reason`. For Antigravity, also `bridge.log`, with every request body and OpenRouter event. |
| `E2E_OPENROUTER_BASE` | `https://openrouter.ai/api` | Another OpenRouter-compatible endpoint, for example a local proxy for debugging. |

The model must support tool calling. A model that often ignores instructions makes runs slow and flaky, because each missed tool call is retried.

There is no way to run single scenarios: all scenarios in one agent share one TUI session, and each depends on the ones before it. Use `E2E_AGENTS` to run one agent.

## Agents

Each profile in `agents/` has the agent's setup and its differences: launch command, keys for approve, deny, answer and interrupt, how to compact, resume and fork, and the known limitations that turn a check into a `todo`.

| Agent | Runs (npm dev dependency, override) | OpenRouter setup | Hooks under test | Startup dialogs | Session id for resume |
|---|---|---|---|---|---|
| Antigravity CLI | `agy` (pinned download, `E2E_ANTIGRAVITY_BIN`), with `AGY_CLI_DISABLE_AUTO_UPDATE=true` | Gemini API key mode (`modelProvider: "gemini"`), `GOOGLE_GEMINI_BASE_URL` set to the local bridge | `plugins/semaphore-hooks`, installed with `agy plugin install` | Onboarding and folder trust: skipped by a seeded `cache/onboarding.json` and `trustedWorkspaces` | Printed on exit (`agy --conversation=<id>`) |
| Claude Code | `claude --plugin-dir <repo>` (`@anthropic-ai/claude-code`, `E2E_CLAUDE_EXECUTABLE`) | `ANTHROPIC_BASE_URL` set to OpenRouter's Anthropic-compatible API | The repo, loaded as a local plugin | Skipped by a seeded `.claude.json` | Printed on exit (`--resume <id>`) |
| Codex | `codex --no-daemon` (`@openai/codex`, `E2E_CODEX_BIN`). The default daemon would outlive the test. | Custom `model_providers.openrouter` with `wire_api = "responses"` (override with `E2E_CODEX_WIRE_API`) | `hooks/codex-hooks.json` as `$CODEX_HOME/hooks.json` | "Hooks need review": the test picks "Trust all and continue", as a user would | Printed on exit (`codex resume <id>`) |
| Copilot CLI | `copilot` (`@github/copilot`, `E2E_COPILOT_BIN`) | BYOK through `COPILOT_PROVIDER_*`, offline mode (no GitHub login) | `plugins/copilot-cli`, installed with `copilot plugin install` | Folder trust: skipped by `trusted_folders` in `config.json` | Printed on exit (`copilot --resume=<id>`) |
| OpenCode 2.x | `opencode` (`@opencode/cli`, `E2E_OPENCODE_BIN`). Its background server is stopped with `opencode service stop` after the tests. | OpenAI-compatible provider pointing at OpenRouter | `.opencode/plugins/semaphore/` (`index.js` and `tui.js`) as a global plugin | None | `opencode session list` |

Each test project asks before every shell command (Claude `defaultMode: "default"`, Codex exec-policy rules, OpenCode permission rules), so the permission scenarios always get a prompt. Antigravity and Copilot ask by default.

If a turn times out or the TUI exits unexpectedly, the agent's remaining scenarios are skipped with the reason.

## Scenarios

In this order, in one run per agent:

1. Startup: boot, then green. Antigravity, Codex and Copilot have no session-start hook, so they skip this.
2. Plain reply: red, then green.
3. Permission approved: yellow while the prompt is open, red after approval, then green.
4. Slow permission prompt: the prompt stays open past the agent's notification delay (Claude Code about 6 s, Copilot at once), so the `Notification` `permission_prompt` hook runs and sets yellow again. Then approved, then green. Antigravity, Codex and OpenCode have no such hook.
5. Permission denied (the dialog's "No" option): yellow, then green. Codex skips this: its only "No" is Esc.
6. Permission denied with feedback ("No", then Tab, in Antigravity and Claude Code; "No, and tell Copilot what to do differently" in Copilot): yellow, red while the agent answers the feedback, then green. Codex and OpenCode skip this: their main-session dialog has no feedback option (in Codex, Esc and "No" end the turn).
7. Esc on a permission prompt: yellow, then green.
8. Interrupt while an approved command runs (Esc; Esc twice in OpenCode; Ctrl+C in Copilot, where Esc doesn't stop a running turn): green within 5 s. "Red while it runs" is the known limitation (`todo`) for every agent except OpenCode: no other agent has a hook that runs on approval.
9. Question: yellow while it is open, then green. Codex switches to Plan mode (Shift+Tab) first, because `request_user_input` only blocks there.
10. Esc on a question: yellow, then green. In Antigravity and Copilot, Esc dismisses the question but the tool still returns, so the turn goes on (red) and ends (green); in the other agents it ends the turn.
11. Compact (`/compact`, or ctrl+x c in OpenCode): red while it compacts, never off, and green afterwards. "Red" is a `todo` for Copilot, which has no hook that runs when compaction ends.
12. `/exit`: off. A `todo` for Antigravity, which has no session-end hook (also in 15 and 16).
13. Resume the session from 12: green (Claude Code also plays the boot animation). A `todo` for Antigravity, Codex and Copilot, which have no session-start hook.
14. `/clear` in the resumed session, after a short turn: green (Claude Code: off, boot, then green).
15. `/exit`: off.
16. Fork the session from 12 (`--fork-session`, `codex fork`, or `/fork` in Antigravity and Copilot), then `/exit`: green, then off. OpenCode has no fork, so it skips this.

Known failures, which are real gaps in the integrations rather than test problems:

- **Antigravity CLI: cancelling runs no hook.** "No" or Esc on a permission prompt leaves the lamp yellow, and Esc on an approved command leaves it yellow too. agy has no hook for a cancelled turn: neither `Stop` nor `PostInvocation` runs.
- **Copilot CLI: cancelling leaves the lamp yellow.** Esc or "No" on a permission prompt, and Ctrl+C on an approved command, run no hook.
- **Copilot CLI: `/clear` turns the lamp off** (`sessionEnd`), and the new session has no hook that turns it back on.

## What this doesn't cover

- **Claude Code's `Notification` `elicitation_dialog`.** It needs an MCP server that elicits.
- **OpenCode's ACP exit watcher** (`watchForExit` in `index.js`). It only runs under `opencode acp`, which these tests don't use.
- **Real usage.** The model is told which tool to call, so these tests check the hook wiring, not whether a real session triggers it.
