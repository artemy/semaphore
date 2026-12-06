// End-to-end tests of the hooks in each agent's real terminal UI. The TUI runs
// in a pseudo-terminal with the fake lamp on PATH, against a real (cheap)
// OpenRouter model, and the test types and presses keys as a person would.
// See README.md in this directory.
//
// The lamp timeline is the sync signal, so the scenarios work the same for
// every agent: a turn has ended when the lamp is back to green after red, a
// prompt is open when it blinks yellow. Agent differences live in the
// profiles in agents/.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { loadConfig } from "./lib/config.mjs";
import { Inconclusive, LAMP, sleep, TurnTimeout } from "./lib/harness.mjs";
import { KEY, loadTuiDeps, TuiHarness } from "./lib/tui.mjs";

import antigravity from "./agents/antigravity.mjs";
import claude from "./agents/claude.mjs";
import codex from "./agents/codex.mjs";
import copilot from "./agents/copilot.mjs";
import opencode from "./agents/opencode.mjs";

const PROFILES = { antigravity, claude, codex, copilot, opencode };
const config = loadConfig();

const toolPrompt = (command) =>
  [
    "This is an automated test of tool permissions.",
    `Call your shell tool exactly once to run this command, verbatim: ${command}`,
    "Do not run any other command and do not ask me anything first.",
    "If the command is rejected or cancelled, do not retry: reply with the single word STOPPED.",
    "Otherwise reply with the single word DONE.",
  ].join(" ");

// Long enough to press Esc while it runs. Some TUIs (Copilot) keep it
// running after Esc and start a turn when it ends, so it is kept short.
const LONG_MS = 15_000;
const LONG_COMMAND = `node -e "setTimeout(() => {}, ${LONG_MS})"`;

for (const name of config.agents.filter((a) => PROFILES[a])) {
  const profile = PROFILES[name];
  const skip =
    (!config.apiKey && "OPENROUTER_API_KEY is not set") ||
    (!config.model(name) && `E2E_MODEL (or E2E_MODEL_${name.toUpperCase()}) is not set`) ||
    loadTuiDeps().error ||
    profile.skip();

  describe(`${profile.title} (${name})`, { skip: skip || false }, () => {
    /** @type {TuiHarness} */
    let h;
    let launch;
    let sessionId;

    // Every turn ends with the lamp green.
    const IDLE = LAMP.GREEN;
    const idleName = "green";

    /** Start the TUI (optionally with extra args) and wait until it takes input. */
    const spawn = async (extraArgs = []) => {
      h.spawn(launch.command, [...launch.args, ...extraArgs], launch.env);
      await h.waitForStableScreen();
      if (profile.afterSpawn) await profile.afterSpawn(h);
      await h.waitForScreen(profile.ready, "the input prompt");
      await h.settle();
    };

    before(async () => {
      h = new TuiHarness(name, config);
      launch = await profile.setup({ harness: h, model: config.model(name), apiKey: config.apiKey });
    });

    after(async () => {
      await h?.kill();
      if (launch && profile.teardown) await profile.teardown(h, launch);
      h?.cleanup();
    });

    const scenario = (title, fn, opts = {}) => {
      test(title, { timeout: config.turnTimeoutMs * (config.retries + 2), skip: opts.skip ?? false }, async (t) => {
        if (h.broken) {
          t.skip(`an earlier scenario left the TUI in an unknown state: ${h.broken.slice(0, 160)}`);
          return;
        }
        for (let attempt = 0; ; attempt++) {
          const since = Date.now();
          try {
            await fn(t, since);
            return;
          } catch (e) {
            if (e instanceof Inconclusive && attempt < config.retries) {
              t.diagnostic(`attempt ${attempt + 1} inconclusive (${e.message}), retrying`);
              await h.settle();
              continue;
            }
            // A timeout or crash leaves the TUI mid-turn: later scenarios
            // would only fail on that.
            if (e instanceof TurnTimeout || h.exited) h.broken = e.message;
            e.message += h.describe(since);
            throw e;
          }
        }
      });
    };

    /** Wait for the turn that started at `since` to end: red at some point, then idle and quiet. */
    const waitTurnEnd = async (since) => {
      await h.waitFor(() => h.lamp.states(since).includes(LAMP.RED) && h.lamp.current() === IDLE, `the lamp to turn ${idleName}`);
      await h.settle();
    };

    /**
     * Wait for the lamp to turn idle after `since` (Esc, deny), then quiet.
     * The TUI is idle again either way, so a lamp that stays wrong is an
     * assertion failure, not a broken session: later scenarios still run.
     */
    const waitIdleAfter = async (since) => {
      await h.waitFor(() => h.firstState([IDLE], since), `the lamp to turn ${idleName}`, 10_000).catch((e) => {
        if (!(e instanceof TurnTimeout)) throw e;
      });
      await h.settle();
    };

    /**
     * Yellow if a prompt opened since `since`, idle if the turn ended first.
     * Idle only counts after red: some agents set idle when they create the
     * session for the first prompt.
     */
    const turnOutcome = (since) => {
      let red = false;
      for (const e of h.lamp.entries()) {
        if (e.t < since || e.kind !== "lamp") continue;
        if (e.text === LAMP.YELLOW) return LAMP.YELLOW;
        if (e.text === LAMP.RED) red = true;
        else if (e.text === IDLE && red) return IDLE;
      }
      return null;
    };

    /** Type a tool prompt and wait until its permission prompt is open. */
    const promptForPermission = async (command, since) => {
      await h.type(toolPrompt(command));
      const first = await h.waitFor(() => turnOutcome(since), "a permission prompt or the end of the turn");
      if (first === IDLE) {
        await h.settle();
        throw new Inconclusive("the turn ended without a permission prompt (did the model call the tool?)");
      }
      // Keep the dialog open a moment, as a person would.
      await sleep(config.holdMs);
    };

    /** Type the question prompt (in the profile's question mode) and wait until the question is open. */
    const askQuestion = async () => {
      if (profile.questionMode && !h.questionMode) {
        await h.press(profile.questionMode, "question mode");
        h.questionMode = true;
        await sleep(1000);
      }
      const asked = Date.now();
      await h.type(profile.questionPrompt);
      const first = await h.waitFor(() => turnOutcome(asked), "a question or the end of the turn");
      if (first === IDLE) {
        await h.settle();
        throw new Inconclusive("the turn ended without a question (did the model call the tool?)");
      }
      await sleep(config.holdMs);
      assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the question was open");
    };

    /** Type /exit, wait for the process to exit, and return the session id to resume. */
    const exitTui = async () => {
      await h.type("/exit");
      await h.waitForExit();
      await h.settle();
      if (profile.sessionIdAfterExit) return profile.sessionIdAfterExit(h, launch);
      return h.plainOutput().match(profile.sessionIdFromExit)?.[1];
    };

    /** The lamp is off after /exit; a todo for agents without a session-end hook. */
    const assertOffAfterExit = async (t, since) => {
      await t.test("off after /exit", { todo: profile.sessionEnd === false ? "known limitation: no session-end hook, see README" : false }, () => {
        assert.equal(h.lamp.current(), LAMP.OFF, `lamp is not off after /exit${h.describe(since)}`);
      });
    };

    scenario(
      "startup: boot animation, then green",
      async (t, since) => {
        await spawn();
        if (!profile.startup) {
          t.skip("no session-start hook (README \"Known limitations\")");
          return;
        }
        // Some TUIs start a server first; the boot animation comes with it.
        await h.waitFor(() => h.lamp.states(since).includes(LAMP.BOOT) && h.lamp.current() === LAMP.GREEN, "boot, then green", 30_000).catch(() => {});
        await h.settle();
        assert.ok(h.lamp.states(since).includes(LAMP.BOOT), "boot animation was not played");
        assert.equal(h.lamp.current(), LAMP.GREEN, "lamp is not green after startup");
      },
    );

    scenario("plain reply: red while working, then green", async (t, since) => {
      await h.type("Reply with the single word hello. Do not use any tools.");
      await waitTurnEnd(since);
      assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the turn`);
    });

    scenario("permission, approve: yellow while asked, red after approval, then green", async (t, since) => {
      await promptForPermission("touch tui-approve.txt", since);
      assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the prompt was open");
      const approved = Date.now();
      await h.press(profile.keys.approve, "approve");
      await waitTurnEnd(approved);
      assert.ok(h.lamp.states(approved).includes(LAMP.RED), "lamp did not turn red after approval");
      assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the turn`);
    });

    scenario(
      "slow permission prompt: notification hook keeps it yellow",
      async (t, since) => {
        await promptForPermission("touch tui-slow.txt", since);
        const asked = h.lamp.entries().find((e) => e.t >= since && e.kind === "lamp" && e.text === LAMP.YELLOW).t;
        // Hold the prompt past the agent's notification delay.
        await sleep(Math.max(0, asked + profile.permissionNotificationAfterMs + 3000 - Date.now()));
        assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the prompt was open");
        const during = h.lamp.entries().filter((e) => e.t >= asked);
        // The fake lamp logs the hook's JSON input, e.g. hook_event_name="Notification" notification_type="permission_prompt".
        const notified = during.some((e) => e.kind === "hook" && /"Notification"/.test(e.text) && /"permission_prompt"/.test(e.text));
        assert.ok(notified, "no Notification (permission_prompt) hook ran while the prompt was open");
        // One yellow from the permission request, one more from the notification hook.
        const yellows = during.filter((e) => e.kind === "lamp" && e.text === LAMP.YELLOW).length;
        assert.ok(yellows >= 2, `expected the Notification hook to set yellow too, saw ${yellows} yellow call(s)`);
        const approved = Date.now();
        await h.press(profile.keys.approve, "approve");
        await waitTurnEnd(approved);
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the turn`);
      },
      { skip: profile.permissionNotificationAfterMs === undefined ? "no permission_prompt notification hook" : false },
    );

    scenario(
      "permission, deny: yellow while asked, then green",
      async (t, since) => {
        await promptForPermission("touch tui-deny.txt", since);
        assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the prompt was open");
        const denied = Date.now();
        await h.press(profile.keys.deny, "deny");
        await waitIdleAfter(denied);
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after denying`);
      },
      { skip: profile.keys.deny ? false : "the permission dialog's only No is Esc, covered below" },
    );

    scenario(
      "permission, deny with feedback: yellow, red while the agent answers, then green",
      async (t, since) => {
        await promptForPermission("touch tui-feedback.txt", since);
        assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the prompt was open");
        await h.press(profile.keys.denyWithFeedback, "deny with feedback");
        await sleep(1000);
        const answered = Date.now();
        // The turn goes on: the model gets the feedback instead of the tool's output.
        await h.type("Do not run that command. Reply with the single word STOPPED.");
        await h.waitFor(() => h.firstState([IDLE], answered), `the lamp to turn ${idleName}`);
        await h.settle();
        await t.test("red while the agent answers the feedback", { todo: profile.feedbackRed === false ? "known limitation, see README" : false }, () => {
          assert.ok(h.lamp.states(answered).includes(LAMP.RED), `lamp did not turn red after the feedback${h.describe(since)}`);
        });
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the turn`);
      },
      { skip: profile.keys.denyWithFeedback ? false : "the permission dialog has no deny-with-feedback option" },
    );

    scenario("Esc on a permission prompt: yellow, then green", async (t, since) => {
      await promptForPermission("touch tui-esc.txt", since);
      assert.equal(h.lamp.current(), LAMP.YELLOW, "lamp was not blinking yellow while the prompt was open");
      const pressed = Date.now();
      await h.press(KEY.ESC, "Esc");
      await waitIdleAfter(pressed);
      assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after Esc`);
    });

    scenario("interrupt while an approved command runs: green", async (t, since) => {
      await promptForPermission(LONG_COMMAND, since);
      const approved = Date.now();
      await h.press(profile.keys.approve, "approve");
      await sleep(config.holdMs);
      const whileRunning = h.lamp.current();
      const pressed = Date.now();
      await h.press(profile.keys.interrupt ?? KEY.ESC, "interrupt");
      // Check soon after the interrupt, well before the command could end by itself
      // (its end runs hooks that turn the lamp idle anyway).
      await h.waitFor(() => h.firstState([IDLE], pressed), "idle", 5000).catch(() => {});
      const idleAfterInterrupt = h.lamp.current();
      // Let a command that survived the interrupt finish, and the turn it may start
      // end, so it doesn't land in the next scenario.
      await sleep(Math.max(0, approved + LONG_MS + 2000 - Date.now()));
      await h.waitFor(() => h.lamp.current() !== LAMP.RED, "a turn after the command to end").catch(() => {});
      await h.settle();
      await t.test("red while the approved command runs", { todo: profile.approvedCommandStaysYellow ? "known limitation, see README" : false }, () => {
        assert.equal(whileRunning, LAMP.RED, `lamp was not red while the approved command ran${h.describe(since)}`);
      });
      assert.equal(idleAfterInterrupt, IDLE, `lamp is not ${idleName} after the interrupt`);
      assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the command's end`);
    });

    scenario(
      "question: yellow while asked, then green",
      async () => {
        await askQuestion();
        const answered = Date.now();
        await h.press(profile.keys.answer, "answer");
        await waitTurnEnd(answered);
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after the turn`);
      },
      { skip: profile.questionPrompt ? false : "no question tool in this TUI" },
    );

    scenario(
      "Esc on a question: yellow, then green",
      async () => {
        await askQuestion();
        const pressed = Date.now();
        await h.press(KEY.ESC, "Esc");
        await waitIdleAfter(pressed);
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after Esc`);
      },
      { skip: profile.questionPrompt ? false : "no question tool in this TUI" },
    );

    scenario("/compact: never off, green afterwards", async (t, since) => {
      if (profile.compactKeys) {
        await h.press(profile.compactKeys, "compact");
        await waitTurnEnd(since);
        t.diagnostic(`lamp during compaction: ${JSON.stringify(h.lamp.states(since))}`);
        assert.ok(!h.lamp.states(since).includes(LAMP.OFF), "lamp turned off during compaction");
        assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after compaction`);
        return;
      }
      const offset = h.output.length;
      await h.type("/compact");
      // Compaction calls the model. The TUIs then say "Compacted",
      // "Context compacted" or "Compaction completed".
      await h.waitFor(() => /compacted|compaction completed/i.test(h.plainOutput(offset)), "the compaction to finish");
      await h.settle();
      t.diagnostic(`lamp during /compact: ${JSON.stringify(h.lamp.states(since))}`);
      assert.ok(!h.lamp.states(since).includes(LAMP.OFF), "lamp turned off during /compact");
      assert.equal(h.lamp.current(), IDLE, `lamp is not ${idleName} after /compact`);
      await t.test("red during /compact", { todo: profile.compactRed ? false : "known limitation: no hook runs when compaction ends, see README" }, () => {
        assert.ok(h.lamp.states(since).includes(LAMP.RED), `lamp was not red during /compact${h.describe(since)}`);
      });
    });

    scenario("/exit: off", async (t, since) => {
      sessionId = await exitTui();
      t.diagnostic(`session id: ${sessionId}`);
      await assertOffAfterExit(t, since);
    });

    const resumeLike = (what, argsFor) => async (t, since) => {
      if (!sessionId) throw new Error("no session id after /exit");
      if (what === "fork" && profile.forkCommand) {
        // Fork from inside the resumed session.
        await spawn(profile.resumeArgs(sessionId));
        await h.type(profile.forkCommand);
        await sleep(2000);
        await h.settle();
      } else {
        await spawn(argsFor(sessionId));
      }
      await t.test(`green on ${what}`, { todo: profile.startup ? false : "known limitation: no session-start hook, see README" }, () => {
        if (profile.resumeBoots !== false) {
          assert.ok(h.lamp.states(since).includes(LAMP.BOOT), `boot animation was not played${h.describe(since)}`);
        }
        assert.equal(h.lamp.current(), LAMP.GREEN, `lamp is not green after ${what}${h.describe(since)}`);
      });
    };

    scenario("resume: green", resumeLike("resume", (id) => profile.resumeArgs(id)));

    scenario("/clear: green afterwards", async (t, since) => {
      // A prompt first, so that the lamp has a known state for agents
      // without a session-start hook.
      await h.type("Reply with the single word hello. Do not use any tools.");
      await waitTurnEnd(since);
      const cleared = Date.now();
      await h.type("/clear");
      await sleep(2000);
      await h.settle();
      if (profile.clearRestarts) {
        const states = h.lamp.states(cleared);
        assert.ok(states.includes(LAMP.BOOT), "boot animation was not played");
      }
      assert.equal(h.lamp.current(), LAMP.GREEN, "lamp is not green after /clear");
    });

    scenario("/exit after resume: off", async (t, since) => {
      await exitTui();
      await assertOffAfterExit(t, since);
    });

    const hasFork = !!(profile.forkArgs || profile.forkCommand);
    scenario("fork: green", resumeLike("fork", (id) => profile.forkArgs?.(id)), { skip: hasFork ? false : "no fork command in this TUI" });

    scenario(
      "/exit after fork: off",
      async (t, since) => {
        await exitTui();
        await assertOffAfterExit(t, since);
      },
      { skip: hasFork ? false : "no fork command in this TUI" },
    );
  });
}
