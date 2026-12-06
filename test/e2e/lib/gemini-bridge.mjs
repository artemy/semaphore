// A local Gemini API endpoint backed by OpenRouter, for agents that only talk
// to Gemini (Antigravity CLI, through GOOGLE_GEMINI_BASE_URL). It translates
// `models/<m>:streamGenerateContent` / `:generateContent` requests into
// OpenAI-style chat completions and the answers back. The model in the URL is
// ignored: every request goes to the test's OpenRouter model.
//
// Only what an agent turn needs: text, tool calls and tool results. Thoughts
// and inline data the agent sends back are dropped.

import { appendFileSync } from "node:fs";
import http from "node:http";
import { OPENROUTER_BASE } from "./config.mjs";

const MAX_OUTPUT_TOKENS = 16_000;

/** Gemini request body → OpenAI chat completions body (without model/stream). */
export function toChat(body) {
  const messages = [];
  const system = (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join("\n").trim();
  if (system) messages.push({ role: "system", content: system });

  // Parts are handled by kind, not by the content's role: Antigravity sends
  // tool results (functionResponse) in "model" contents.
  // Tool call ids are optional in Gemini. Calls without one get a generated
  // id; results without one are matched to an open call by name.
  let open = [];
  let seq = 0;
  // Every tool call needs a result before the next assistant or user message.
  const closeOpen = () => {
    for (const c of open) messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify({ error: "cancelled" }) });
    open = [];
  };
  for (const content of body.contents ?? []) {
    const parts = content.parts ?? [];
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("");
    const calls = parts.filter((p) => p.functionCall).map((p) => ({
      id: p.functionCall.id || `call_${seq++}`,
      name: p.functionCall.name,
      args: p.functionCall.args ?? {},
    }));
    const fromModel = content.role === "model";

    if (calls.length || (fromModel && text)) {
      closeOpen();
      const msg = { role: "assistant", content: (fromModel && text) || null };
      if (calls.length) {
        msg.tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
      }
      messages.push(msg);
      open = calls;
    }
    for (const { functionResponse: fr } of parts.filter((p) => p.functionResponse)) {
      const i = open.findIndex((c) => (fr.id ? c.id === fr.id : c.name === fr.name));
      const result = JSON.stringify(fr.response ?? {});
      if (i >= 0) {
        messages.push({ role: "tool", tool_call_id: open.splice(i, 1)[0].id, content: result });
      } else {
        // No matching call (e.g. it was compacted away): keep it as text.
        closeOpen();
        messages.push({ role: "user", content: `Result of ${fr.name}: ${result}` });
      }
    }
    if (!fromModel && text) {
      closeOpen();
      messages.push({ role: "user", content: text });
    }
  }
  closeOpen();

  const tools = (body.tools ?? [])
    .flatMap((t) => t.functionDeclarations ?? [])
    .map((f) => {
      const { $schema, ...parameters } = f.parametersJsonSchema ?? lowerTypes(f.parameters) ?? { type: "object", properties: {} };
      return { type: "function", function: { name: f.name, description: f.description ?? "", parameters } };
    });

  const gen = body.generationConfig ?? {};
  const chat = { messages, max_tokens: Math.min(gen.maxOutputTokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS) };
  if (tools.length) chat.tools = tools;
  if (gen.temperature !== undefined) chat.temperature = gen.temperature;
  return chat;
}

/** Gemini's OpenAPI-style schema (`type: "OBJECT"`) → JSON Schema. */
function lowerTypes(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(lowerTypes);
  const out = {};
  for (const [k, v] of Object.entries(schema)) out[k] = k === "type" && typeof v === "string" ? v.toLowerCase() : lowerTypes(v);
  return out;
}

const FINISH = { stop: "STOP", length: "MAX_TOKENS", tool_calls: "STOP", content_filter: "SAFETY" };

function usageMetadata(u) {
  if (!u) return undefined;
  return { promptTokenCount: u.prompt_tokens ?? 0, candidatesTokenCount: u.completion_tokens ?? 0, totalTokenCount: u.total_tokens ?? 0 };
}

function candidate(parts, finish) {
  const c = { content: { role: "model", parts }, index: 0 };
  if (finish) c.finishReason = FINISH[finish] ?? "STOP";
  return c;
}

function callParts(calls) {
  return calls.filter(Boolean).map((c) => {
    let args = {};
    try {
      args = c.arguments ? JSON.parse(c.arguments) : {};
    } catch {
      args = { _raw: c.arguments };
    }
    return { functionCall: { id: c.id, name: c.name, args } };
  });
}

/** Read an OpenAI SSE stream, calling `onEvent` with each parsed JSON event. */
async function readSse(res, onEvent) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let ev;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      onEvent(ev);
    }
  }
}

export class GeminiBridge {
  /**
   * @param {{ apiKey: string, model: string, logFile?: string, verbose?: boolean }} opts
   * verbose: also log every request body and upstream event (large).
   */
  constructor({ apiKey, model, logFile, verbose = false }) {
    this.verbose = verbose;
    this.apiKey = apiKey;
    this.model = model;
    this.logFile = logFile;
    this.server = http.createServer((req, res) =>
      this.handle(req, res).catch((e) => (e.name === "AbortError" ? res.end() : this.fail(res, 502, e.message))),
    );
  }

  /** Start on a free local port; returns the base URL for GOOGLE_GEMINI_BASE_URL. */
  async start() {
    await new Promise((r) => this.server.listen(0, "127.0.0.1", r));
    this.server.unref(); // Never keeps the test process alive.
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    return this.url;
  }

  close() {
    this.server.closeAllConnections?.();
    return new Promise((r) => this.server.close(() => r()));
  }

  log(text) {
    if (this.logFile) appendFileSync(this.logFile, `${Date.now()} ${text}\n`);
  }

  fail(res, code, message) {
    this.log(`error ${code} ${message}`);
    if (res.headersSent) return res.end();
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code, message, status: code === 404 ? "NOT_FOUND" : "UNAVAILABLE" } }));
  }

  async handle(req, res) {
    let raw = "";
    for await (const c of req) raw += c;
    const path = (req.url ?? "").split("?")[0];
    const method = path.match(/:(\w+)$/)?.[1];
    this.log(`${req.method} ${req.url}`);
    if (req.method !== "POST" || !method) return this.fail(res, 404, `not supported: ${req.method} ${path}`);
    const body = raw ? JSON.parse(raw) : {};
    if (this.verbose) this.log(`in ${raw}`);

    if (method === "countTokens") {
      const n = Math.ceil(JSON.stringify(body).length / 4);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ totalTokens: n }));
    }
    if (method !== "streamGenerateContent" && method !== "generateContent") return this.fail(res, 404, `not supported: ${method}`);

    const chat = { ...toChat(body.request ?? body), model: this.model, stream: true, stream_options: { include_usage: true } };
    // When the agent cancels (Esc), stop generating, so no tokens are spent on it.
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) {
        this.log("cancelled by the client");
        abort.abort();
      }
    });
    const upstream = await fetch(`${OPENROUTER_BASE}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(chat),
      signal: abort.signal,
    });
    if (!upstream.ok) return this.fail(res, upstream.status, `OpenRouter: ${(await upstream.text()).slice(0, 500)}`);

    const streaming = method === "streamGenerateContent";
    if (streaming) res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\r\n\r\n`);

    let text = "";
    let finish = null;
    let usage = null;
    const calls = [];
    await readSse(upstream, (ev) => {
      if (this.verbose) this.log(`up ${JSON.stringify(ev)}`);
      if (ev.error) throw new Error(`OpenRouter: ${JSON.stringify(ev.error).slice(0, 500)}`);
      if (ev.usage) usage = ev.usage;
      const choice = ev.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      if (delta.content) {
        text += delta.content;
        if (streaming) send({ candidates: [candidate([{ text: delta.content }])] });
      }
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { id: "", name: "", arguments: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.arguments += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    });

    const tools = callParts(calls);
    this.log(`done finish=${finish} text=${text.length} calls=${tools.map((p) => p.functionCall.name).join(",")}`);
    const last = { candidates: [candidate(tools.length ? tools : [{ text: "" }], finish ?? "stop")], usageMetadata: usageMetadata(usage) };
    if (streaming) {
      send(last);
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    const parts = [...(text ? [{ text }] : []), ...tools];
    res.end(JSON.stringify({ ...last, candidates: [candidate(parts, finish ?? "stop")] }));
  }
}
