# Semaphore CLI

[![npm version](https://img.shields.io/npm/v/semaphore-cli?logo=npm)](https://www.npmjs.com/package/semaphore-cli)
[![MIT License](https://img.shields.io/github/license/artemy/semaphore)](LICENSE.md)

![Antigravity CLI](https://img.shields.io/badge/Antigravity_CLI-supported-green)
![Claude Code](https://img.shields.io/badge/Claude_Code-supported-green) ![Codex](https://img.shields.io/badge/Codex-supported-green) ![GitHub Copilot CLI](https://img.shields.io/badge/GitHub_Copilot_CLI-supported-green) ![OpenCode](https://img.shields.io/badge/OpenCode-supported-green)

🚦 Command-line tool for Semaphore, a USB status light. Hook it up to [Claude Code](https://claude.ai/code), [Codex](https://github.com/openai/codex), [GitHub Copilot CLI](https://github.com/features/copilot/cli), [OpenCode](https://opencode.ai) or [Antigravity CLI](https://antigravity.google) and see your agent status on a light indicator.

> [!TIP]
> Needs a board running the [Semaphore firmware](https://github.com/artemy/semaphore-firmware).

## Features

- Light up one color at a time: green, yellow, or red
- Steady or blinking, with a configurable blink speed
- Read back the current state of the light
- Replay the startup animation on demand
- Ready-made hooks for Claude Code, Codex, GitHub Copilot CLI, OpenCode, and Antigravity (support for more harnesses is in the future)

## Getting started

### Prerequisites

- Node.js 18+
- A Semaphore light connected over USB. See the [firmware README](https://github.com/artemy/semaphore-firmware) for supported boards and flashing instructions.

### Installing

```shell
npm install -g semaphore-cli
```

Or from source:

```shell
git clone https://github.com/artemy/semaphore
cd semaphore
npm install
npm install -g .
```

### How to use

```
semaphore <color> on
semaphore <color> blink [half_period_ms]
semaphore off
semaphore status
semaphore boot
```

- `<color>` is `red`, `yellow` or `green`. The light shows one color at a time.
- The blink half-period is 20–5000 ms (default 500).
- `--soft` (or `-s`) exits silently with code 0 when the light is unplugged or unreachable (recommended for use in hooks).

Examples:

```shell
semaphore red on             # steady red
semaphore green blink 250    # fast blinking green
semaphore off                # turn the light off
semaphore status             # get the current state
```

## Hooks

Hooks make the light follow your agent's session automatically:

| Light        | Meaning                |
|--------------|------------------------|
| green        | Idle, waiting for you  |
| red          | Agent is busy          |
| yellow blink | Agent needs your input |
| off          | No active session      |

⚠️ All hooks call `semaphore` from your `PATH`, so install the CLI globally first (see [Installing](#installing)).

Every hook command uses `--soft`. An unplugged light never breaks your session, and no hook output ends up in the model's context.

### Antigravity CLI

Run from your terminal:

```shell
agy plugin install https://github.com/artemy/semaphore
```

Or from a local clone:

```shell
agy plugin install ./plugins/semaphore-hooks
```

<details>
<summary>Hook events</summary>

| Light        | Antigravity events                                         |
|--------------|------------------------------------------------------------|
| green        | `Stop`                                                     |
| red          | `PreInvocation`, `PostToolUse`                             |
| yellow blink | `PreToolUse` (on `ask_question`, `run_command`)            |

Known limitations:

- Cancelling runs no hook: after you deny a permission prompt or press Esc on it, the light stays yellow, and after you interrupt a turn, it stays as it was (red, or yellow during an approved command).
- Antigravity runs the first hook (`SessionStart`) just before the first model call of a session, not when the CLI starts, so there is no startup animation and the light does not turn green before the first prompt. The plugin does not use `SessionStart`.
- Antigravity has no `SessionEnd` hook, so the light does not turn off when you exit the CLI.
- There is no `PermissionRequest` hook, so yellow comes from `PreToolUse` on `ask_question` and `run_command`. Commands that are already allowed briefly flash yellow before they run, and a command you approved stays yellow until it finishes.

</details>

### Claude Code

Run from inside Claude Code:

```
/plugin marketplace add artemy/semaphore
/plugin install semaphore-hooks@semaphore
```

To set up the hooks without the plugin, merge the `hooks` key from [`hooks/hooks.json`](hooks/hooks.json) into your `.claude/settings.json`.

<details>
<summary>Hook events</summary>

| Light        | Hook events                                                                                              |
|--------------|----------------------------------------------------------------------------------------------------------|
| green        | `SessionStart` (after the boot animation), `Stop`, `StopFailure`, `Interrupt`, `PostCompact` (on `manual`) |
| red          | `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `PreCompact` (on `manual`)    |
| yellow blink | `PermissionRequest`, `Notification` (permission prompts and questions)                                   |
| off          | `SessionEnd`                                                                                             |

`/compact` turns the light red while Claude Code compacts, then green. Automatic compaction leaves the light as it is: `SessionStart` skips compaction, and the compaction hooks only match `manual`, so an automatic compaction mid-turn does not turn the light green.

When you reject a permission prompt with feedback ("No", then Tab), Claude Code goes on with the turn, and `PostToolBatch` turns the light red while it answers.

Known limitations:

- The `Interrupt` hook needs Claude Code 2.1.335 or later. On older versions, if you press Esc, or reject a permission prompt in a way that ends the turn, the light stays red or yellow until your next prompt.
- Hooks also run for tool calls made by subagents, and Claude Code has no hook setting to exclude them. A background subagent's tool calls turn the light red, even after Claude Code has stopped (green) or while a prompt is waiting for you (yellow).
- While a command you approved is running, the light stays yellow and turns red only when the command finishes. Claude Code has no hook that runs when you approve a permission prompt; `PostToolUse` runs after the tool.

</details>

### Codex

Run from your terminal:

```shell
codex plugin marketplace add artemy/semaphore
codex plugin add semaphore-hooks@semaphore
```

⚠️ The next time you start Codex, it asks you to review the new hooks.

To set up the hooks without the plugin, copy the contents of [`hooks/codex-hooks.json`](hooks/codex-hooks.json) into your `.codex/hooks.json`.

<details>
<summary>Hook events</summary>

| Light        | Hook events                                                    |
|--------------|----------------------------------------------------------------|
| green        | `Stop`, `Interrupt`, `PostCompact` (on `manual`)               |
| red          | `UserPromptSubmit`, `PostToolUse`, `PreCompact` (on `manual`)  |
| yellow blink | `PermissionRequest`, `PreToolUse` (on `request_user_input`)    |
| off          | `SessionEnd`                                                   |

`/compact` turns the light red while Codex compacts, then green. Automatic compaction leaves the light as it is: during a turn it stays red, because the turn is still running.

Declining an approval in the Codex TUI (Esc, or "No, and tell Codex what to do differently") ends the turn and runs `Interrupt`, so the light turns green.

Known limitations:

- Codex runs `SessionStart` with the first prompt, not at launch, so there is no startup animation and the light does not turn green before the first prompt. The hooks do not use `SessionStart`.
- While a command you approved is running, the light stays yellow and turns red only when the command finishes. Codex has no hook that runs when you approve a permission prompt.

</details>

### GitHub Copilot CLI

Register the Semaphore marketplace and install its Copilot CLI plugin:

```shell
copilot plugin marketplace add artemy/semaphore
copilot plugin install semaphore-hooks@semaphore
```

Restart Copilot CLI after installing the plugin. Every hook uses `--soft` and suppresses command output so the light works without interrupting the session or affecting hook output.

<details>
<summary>Hook events</summary>

| Light        | Hook events                                                                                 |
|--------------|---------------------------------------------------------------------------------------------|
| green        | `agentStop`                                                                                |
| red          | `userPromptSubmitted`, `preToolUse`, `postToolUse`, `postToolUseFailure`                    |
| yellow blink | `permissionRequest`, `notification` (permission prompts and elicitation dialogs)            |
| off          | `sessionEnd`                                                                                |

Known limitations:

- Copilot CLI runs the first hook (`sessionStart`) with the first prompt, not at launch, so there is no startup animation and the light does not turn green before the first prompt. The plugin does not use `sessionStart`.
- While a command you approved is running, the light stays yellow and turns red only when the command finishes. Copilot CLI has no hook that runs when you approve a permission prompt.
- Cancelling runs no hook: after Esc or "No" on a permission prompt, the light stays yellow, and after Ctrl+C on a running turn, it stays as it was. `agentStop` only runs when a turn ends by itself.
- `/clear` runs `sessionEnd`, so the light turns off until your next prompt. The new session runs no hook before that.
- `/compact` leaves the light green. Copilot CLI has `preCompact` but no hook that runs when compaction ends, so the plugin does not use it.

</details>

### OpenCode

Requires OpenCode 2.x.

Copy the [`.opencode/plugins/semaphore/`](.opencode/plugins/semaphore) directory into `~/.config/opencode/plugins/` to use it in every project, or into a project's `.opencode/plugins/` to use it in that project only. OpenCode loads it automatically on the next start.

An npm package for the plugin is planned.

<details>
<summary>Plugin events</summary>

| Light        | OpenCode events                                                                                                        |
|--------------|------------------------------------------------------------------------------------------------------------------------|
| green        | `session.created`, `session.execution.succeeded`, `session.execution.failed`, `session.execution.interrupted` |
| red          | `session.execution.started`, `session.step.started`, `form.replied`, `form.cancelled`, `permission.replied`          |
| yellow blink | `permission.asked`, `form.created`                                                                                   |
| off          | TUI exit or TUI plugin unload (`tui.js`), server plugin unload (`index.js`)                                          |

`permission.replied` and `form.cancelled` turn the light red, whatever the answer. After an allow the tool runs, and after a reject with a message the turn goes on. A plain reject, or a dismissed question, ends the turn, and `session.execution.interrupted` then turns the light green. `/compact` (ctrl+x c) runs as a turn, so the light is red while OpenCode compacts.

Session events from subagent (child) sessions do not drive the light. A subagent's permission prompts and forms still do.

The startup animation plays when the OpenCode service loads the plugin.

</details>

## Built with

- [Node.js](https://nodejs.org/)
- [node-hid](https://github.com/node-hid/node-hid) - USB HID access

## Contributing

Pull requests are welcome. For major changes, please open an issue first to discuss what you would like to change.

## License

This project is licensed under the MIT License. See [LICENSE.md](LICENSE.md) for details.
