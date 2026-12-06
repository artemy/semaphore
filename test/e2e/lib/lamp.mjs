// A fake `semaphore` on PATH. Every hook call appends one line to a log file,
// and the test client appends its own markers to the same file, so one
// timeline shows what the lamp did relative to what the client did.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class FakeLamp {
  constructor(dir) {
    this.binDir = join(dir, "bin");
    this.logFile = join(dir, "lamp.log");
    mkdirSync(this.binDir, { recursive: true });
    writeFileSync(this.logFile, "");
    const script = join(this.binDir, "semaphore");
    // Besides the lamp call, log a summary of the JSON the agent passes the
    // hook on stdin (event name, reason, ...), to explain unexpected calls.
    // stdin is read for at most 300 ms, in case the agent never closes it.
    writeFileSync(
      script,
      `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const log = ${JSON.stringify(this.logFile)};
const args = process.argv.slice(2).join(" ");
appendFileSync(log, Date.now() + " lamp " + args + "\\n");
if (process.stdin.isTTY) process.exit(0);
let input = "";
const done = () => {
  const text = input.trim();
  if (text) {
    let summary = text.replace(/\\s+/g, " ").slice(0, 200);
    try {
      const j = JSON.parse(text);
      const keys = ["hook_event_name", "hookEventName", "event", "reason", "source", "notification_type", "tool_name", "toolName", "stopReason"];
      const picked = keys.filter((k) => j[k] !== undefined).map((k) => k + "=" + JSON.stringify(j[k]));
      if (picked.length) summary = picked.join(" ");
    } catch {}
    appendFileSync(log, Date.now() + " hook " + summary + "\\n");
  }
  process.exit(0);
};
setTimeout(done, 300);
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", done);
process.stdin.on("error", done);
`,
    );
    chmodSync(script, 0o755);
  }

  /** Add a client-side marker to the timeline. */
  mark(text) {
    appendFileSync(this.logFile, `${Date.now()} mark ${text}\n`);
  }

  /** All entries: { t, kind: "lamp" | "mark", text }. Lamp text has --soft removed. */
  entries() {
    if (!existsSync(this.logFile)) return [];
    return readFileSync(this.logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [t, kind, ...rest] = line.split(" ");
        const words = rest.filter((w) => w !== "--soft" && w !== "-s");
        return { t: Number(t), kind, text: words.join(" ") };
      });
  }

  /** Lamp states only, as a list of strings like "red on". */
  states(sinceT = 0) {
    return this.entries()
      .filter((e) => e.kind === "lamp" && e.t >= sinceT)
      .map((e) => e.text);
  }

  /** The state the lamp shows now: the last SET (status and boot leave it). */
  current() {
    const sets = this.states().filter((s) => s !== "status" && s !== "boot");
    return sets.at(-1) ?? null;
  }

  /** The timeline as text, for failure messages. */
  timeline(sinceT = 0) {
    const entries = this.entries().filter((e) => e.t >= sinceT);
    const t0 = entries[0]?.t ?? 0;
    return entries
      .map((e) => `  +${String(e.t - t0).padStart(6)}ms ${e.kind === "lamp" ? "LAMP " : e.kind === "hook" ? "  in " : "     "}${e.text}`)
      .join("\n");
  }
}
