// Runs an agent's real terminal UI in a pseudo-terminal, with the fake lamp
// on PATH and an isolated HOME. Keys are sent as a user would type them; the
// lamp timeline is the sync signal ("wait until the lamp turns yellow, then
// press Esc"). The screen is kept in a headless xterm to know when the TUI
// takes input, to get past dialogs, and to explain failures.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedEnv, sleep, TurnTimeout } from "./harness.mjs";
import { FakeLamp } from "./lamp.mjs";

const require = createRequire(import.meta.url);

export const KEY = {
  ENTER: "\r",
  TAB: "\t",
  ESC: "\x1b",
  UP: "\x1b[A",
  DOWN: "\x1b[B",
  RIGHT: "\x1b[C",
  CTRL_X: "\x18",
  CTRL_C: "\x03",
  SHIFT_TAB: "\x1b[Z",
};

const COLS = 120;
const ROWS = 40;

/** Load the PTY and terminal packages, or return why they are missing. */
export function loadTuiDeps() {
  try {
    return { pty: require("@lydell/node-pty"), Terminal: require("@xterm/headless").Terminal };
  } catch (e) {
    return { error: `run \`npm install\` in test/e2e first (${e.message.split("\n")[0]})` };
  }
}

export class TuiHarness {
  constructor(name, config) {
    this.config = config;
    this.root = mkdtempSync(join(tmpdir(), `semaphore-e2e-tui-${name}-`));
    this.home = join(this.root, "home");
    this.workdir = join(this.root, "work");
    mkdirSync(this.home, { recursive: true });
    mkdirSync(this.workdir, { recursive: true });
    this.lamp = new FakeLamp(this.root);
    this.proc = null;
  }

  baseEnv() {
    return isolatedEnv({ home: this.home, binDir: this.lamp.binDir });
  }

  /** Start `command` in a fresh PTY. Only one process runs at a time. */
  spawn(command, args, env) {
    const { pty, Terminal } = loadTuiDeps();
    this.term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
    this.output = "";
    this.exited = null;
    this.lamp.mark(`spawn ${[command, ...args].join(" ")}`.slice(0, 120));
    const proc = pty.spawn(command, args, { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: this.workdir, env: { ...env, TERM: "xterm-256color" } });
    proc.onData((d) => {
      this.output += d;
      this.term.write(d);
    });
    proc.onExit((e) => {
      this.exited = e;
      this.lamp.mark(`process exited ${e.exitCode}`);
    });
    this.proc = proc;
  }

  /** Type text, then Enter as a separate key press (one write would be a paste). */
  async type(text) {
    this.lamp.mark(`type: ${text.slice(0, 60)}`);
    this.proc.write(text);
    await sleep(400);
    this.proc.write(KEY.ENTER);
  }

  /** Press one key, or several in a row (an array) with a short gap so each is read on its own. */
  async press(keys, name = JSON.stringify(keys)) {
    this.lamp.mark(`press ${name}`);
    for (const [i, key] of [keys].flat().entries()) {
      if (i > 0) await sleep(250);
      this.proc.write(key);
    }
  }

  /** Wait until the screen matches `re` (for dialogs and readiness, not for lamp states). */
  waitForScreen(re, what = String(re), timeoutMs = 60_000) {
    return this.waitFor(() => re.test(this.screen()), `the screen to show ${what}`, timeoutMs);
  }

  /** Wait until the screen has not changed for `quietMs` (TUIs draw a few frames while starting). */
  async waitForStableScreen(quietMs = 1000, timeoutMs = 30_000) {
    const start = Date.now();
    let last = this.screen();
    let since = Date.now();
    while (Date.now() - since < quietMs) {
      if (Date.now() - start > timeoutMs) throw new TurnTimeout(`the screen kept changing for ${timeoutMs} ms`);
      await sleep(100);
      const now = this.screen();
      if (now !== last) {
        last = now;
        since = Date.now();
      }
    }
  }

  /** The first entry since `since` that shows one of `states`; returns the state. */
  firstState(states, since) {
    return this.lamp.entries().find((e) => e.t >= since && e.kind === "lamp" && states.includes(e.text))?.text;
  }

  /** Visible screen text, trailing blank lines dropped. */
  screen() {
    if (!this.term) return "";
    const buf = this.term.buffer.active;
    const lines = [];
    for (let i = 0; i < this.term.rows; i++) lines.push(buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "");
    return lines.join("\n").replace(/\s+$/, "");
  }

  /** Everything the process printed (from `offset`), escape sequences removed (survives the screen being cleared). */
  plainOutput(offset = 0) {
    // eslint-disable-next-line no-control-regex
    return this.output.slice(offset).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]|\x1b[=>]/g, "");
  }

  /** Poll until `check()` returns a truthy value; return it. */
  async waitFor(check, what, timeoutMs = this.config.turnTimeoutMs) {
    const start = Date.now();
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() - start > timeoutMs) throw new TurnTimeout(`timed out after ${timeoutMs} ms waiting for ${what}`);
      await sleep(100);
    }
  }

  /** The first hook call since `since` whose JSON input has this event name. */
  hook(event, since) {
    return this.lamp.entries().find((e) => e.t >= since && e.kind === "hook" && e.text.includes(`hook_event_name=${JSON.stringify(event)}`));
  }

  waitForHook(event, since, timeoutMs) {
    return this.waitFor(() => this.hook(event, since), `the ${event} hook`, timeoutMs);
  }

  /** Wait for the first of several hook events; returns its name. */
  waitForAnyHook(events, since, timeoutMs) {
    return this.waitFor(() => events.find((e) => this.hook(e, since)), `one of the hooks ${events.join(", ")}`, timeoutMs);
  }

  /** Wait until no lamp call has happened for `quietMs` (max `maxMs`). */
  async settle(quietMs = 1200, maxMs = 8000) {
    const start = Date.now();
    for (;;) {
      const last = this.lamp.entries().filter((e) => e.kind === "lamp").at(-1)?.t ?? 0;
      const now = Date.now();
      if (now - Math.max(last, start) >= quietMs || now - start >= maxMs) return;
      await sleep(150);
    }
  }

  waitForExit(timeoutMs = 15_000) {
    return this.waitFor(() => this.exited, "the process to exit", timeoutMs);
  }

  /** Kill the process if it is still running. */
  async kill() {
    if (this.proc && !this.exited) {
      this.lamp.mark("kill");
      this.proc.kill();
      await this.waitForExit(5000).catch(() => {});
    }
  }

  cleanup() {
    if (this.config.keepTmp) return;
    try {
      rmSync(this.root, { recursive: true, force: true });
    } catch {}
  }

  /** Text for assertion messages: the timeline and the current screen. */
  describe(since = 0) {
    const screen = this.screen().split("\n").map((l) => `  | ${l}`).join("\n");
    return `\nlamp timeline:\n${this.lamp.timeline(since)}\nscreen:\n${screen}\n(temp dir: ${this.root}${this.config.keepTmp ? "" : ", set E2E_KEEP_TMP=1 to keep it"})`;
  }
}
