import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { makeHub } from "./helpers.js";
import { sse } from "./ai-helpers.js";
import { withoutThinking } from "../src/ai/backends.js";

/**
 * A stand-in for Ollama's /api/chat: records each request body and answers with a thinking model's reasoning in
 * `message.thinking` (or, with `inline`, between <think> tags at the start of `content`), then the answer.
 */
async function fakeOllama(opts: { inline?: boolean; refuseThink?: boolean } = {}) {
  const bodies: Record<string, unknown>[] = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      if (req.url === "/api/version") { res.end(JSON.stringify({ version: "0.20.0" })); return; }
      if (req.url === "/api/ps") { res.end(JSON.stringify({ models: [] })); return; }
      if (req.url !== "/api/chat") { res.statusCode = 404; res.end("{}"); return; }
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      if (opts.refuseThink && "think" in body && body.think !== false) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "\"qwen-test\" does not support thinking" }));
        return;
      }
      const thinks = body.think === true || body.think === "high";
      const lines: unknown[] = [];
      if (thinks && !opts.inline) lines.push({ message: { role: "assistant", content: "", thinking: "SECRET REASONING about the pool" } });
      if (opts.inline) lines.push({ message: { role: "assistant", content: "<think>" } }, { message: { role: "assistant", content: "SECRET REASONING" } }, { message: { role: "assistant", content: "</think>\n\n" } });
      lines.push({ message: { role: "assistant", content: "Swap one disk " } }, { message: { role: "assistant", content: "at a time." } });
      lines.push({ done: true, prompt_eval_count: 10, eval_count: 5 });
      if (body.stream === false) { res.end(JSON.stringify({ message: { content: opts.inline ? "<think>SECRET REASONING</think>\nSwap one disk at a time." : "Swap one disk at a time.", ...(thinks ? { thinking: "SECRET REASONING" } : {}) }, done: true })); return; }
      res.setHeader("content-type", "application/x-ndjson");
      res.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  return { bodies, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, close: () => srv.close() };
}

async function turn(t: ReturnType<typeof makeHub>, body: Record<string, unknown>) {
  const res = await t.api("/ai/chat/stream", { method: "POST", json: body });
  return sse(await res.text());
}

test("Think harder: sent to the model only for a turn that asks for it, kept with the chat, thinking never stored", async () => {
  const o = await fakeOllama();
  // The owner's hub: thinking off for every chat (EA_OLLAMA_THINK=false).
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "qwen-test", ollamaThink: "false" });
  try {
    const events = await turn(t, { session_id: "jamie-1", message: "What order should I swap the NAS disks in?", think: true });
    const done = events.find((e) => e.event === "done")?.data;
    assert.equal(done?.reply, "Swap one disk at a time.");
    const tokens = events.filter((e) => e.event === "token").map((e) => e.data.token).join("");
    assert.ok(!tokens.includes("SECRET"), "thinking was streamed as the answer");
    const asked = o.bodies.filter((b) => Array.isArray(b.messages));
    assert.ok(asked.length > 0);
    assert.ok(asked.every((b) => b.think === true), "every model call of a thinking turn thinks");

    // Kept with the chat: in the chat itself and in the list, so another device shows the switch on.
    const s = await (await t.api("/ai/sessions/jamie-1")).json() as { think: boolean; messages: { role: string; content: string }[] };
    assert.equal(s.think, true);
    assert.ok(!JSON.stringify(s.messages).includes("SECRET"), "thinking was stored with the reply");
    const list = await (await t.api("/ai/sessions")).json() as { sessions: { session_id: string; think: boolean }[] };
    assert.equal(list.sessions.find((x) => x.session_id === "jamie-1")?.think, true);

    // A turn that says nothing of it (the Watch): the hub's default, and the chat's switch stays as it was.
    o.bodies.length = 0;
    await turn(t, { session_id: "jamie-1", message: "How long does one take?" });
    assert.ok(o.bodies.length > 0 && o.bodies.every((b) => b.think === false), "the hub's default (off) applies");
    assert.equal((await (await t.api("/ai/sessions/jamie-1")).json() as { think: boolean }).think, true);

    // Switched off in the chat: the default again, and the chat says off.
    o.bodies.length = 0;
    await turn(t, { session_id: "jamie-1", message: "And the last one?", think: false });
    assert.ok(o.bodies.every((b) => b.think === false));
    assert.equal((await (await t.api("/ai/sessions/jamie-1")).json() as { think: boolean }).think, false);
  } finally { t.cleanup(); o.close(); }
});

test("Think harder: no think field for a hub that leaves the model's default, and a new chat starts off", async () => {
  const o = await fakeOllama();
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "qwen-test" });
  try {
    await turn(t, { session_id: "alex-1", message: "Hello" });
    assert.ok(o.bodies.length > 0 && o.bodies.every((b) => !("think" in b)), "nothing is said of thinking when nothing asks for it");
    assert.equal((await (await t.api("/ai/sessions/alex-1")).json() as { think: boolean }).think, false);
    // The plain (not streamed) route thinks the same way.
    o.bodies.length = 0;
    const out = await (await t.api("/ai/chat", { method: "POST", json: { session_id: "alex-1", message: "Again", think: true } })).json() as { reply: string };
    assert.equal(out.reply, "Swap one disk at a time.");
    assert.ok(o.bodies.every((b) => b.think === true));
  } finally { t.cleanup(); o.close(); }
});

test("Think harder: gpt-oss is asked for high effort, not true", async () => {
  const o = await fakeOllama();
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "gpt-oss:20b", ollamaThink: "low" });
  try {
    await turn(t, { session_id: "robin-1", message: "Plan my week", think: true });
    assert.ok(o.bodies.length > 0 && o.bodies.every((b) => b.think === "high"));
    o.bodies.length = 0;
    await turn(t, { session_id: "robin-1", message: "Thanks" });
    assert.ok(o.bodies.every((b) => b.think === "low"), "the configured effort otherwise");
  } finally { t.cleanup(); o.close(); }
});

test("Think harder: a model that cannot think answers as it always has", async () => {
  const o = await fakeOllama({ refuseThink: true });
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "qwen-test" });
  try {
    const events = await turn(t, { session_id: "jamie-2", message: "Hello", think: true });
    assert.equal(events.find((e) => e.event === "done")?.data.reply, "Swap one disk at a time.");
    assert.ok(o.bodies.some((b) => b.think === true) && o.bodies.some((b) => !("think" in b)), "asked with think, then again without");
  } finally { t.cleanup(); o.close(); }
});

test("Think harder: reasoning written into the answer between <think> tags is neither streamed nor stored", async () => {
  const o = await fakeOllama({ inline: true });
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "qwen-test" });
  try {
    const events = await turn(t, { session_id: "alex-2", message: "Hello", think: true });
    const tokens = events.filter((e) => e.event === "token").map((e) => e.data.token).join("");
    assert.equal(tokens, "Swap one disk at a time.");
    assert.equal(events.find((e) => e.event === "done")?.data.reply, "Swap one disk at a time.");
    const s = await (await t.api("/ai/sessions/alex-2")).json() as { messages: { role: string; content: string }[] };
    assert.ok(!JSON.stringify(s.messages).includes("SECRET"));
  } finally { t.cleanup(); o.close(); }
  assert.equal(withoutThinking("<think>a</think>\n\nB"), "B");
  assert.equal(withoutThinking("<thi", true), "");
  assert.equal(withoutThinking("<this is fine", true), "<this is fine");
  assert.equal(withoutThinking("a < b"), "a < b");
  assert.equal(withoutThinking("Use the <think> tag"), "Use the <think> tag");
});

test("Think harder: switched in a chat the hub has, from any device", async () => {
  const o = await fakeOllama();
  const t = makeHub({ aiFake: false, ollamaUrl: o.url, ollamaModel: "qwen-test" });
  try {
    await turn(t, { session_id: "robin-2", message: "Hello" });
    const on = await (await t.api("/ai/sessions/robin-2", { method: "PATCH", json: { think: true } })).json() as { think: boolean; title: string };
    assert.equal(on.think, true);
    assert.equal(on.title, "Hello");
    assert.equal((await t.api("/ai/sessions/nobody", { method: "PATCH", json: { think: true } })).status, 404);
    assert.equal((await t.api("/ai/sessions/robin-2", { method: "PATCH", json: {} })).status, 422);
    // A rename leaves the switch as it is.
    const renamed = await (await t.api("/ai/sessions/robin-2", { method: "PATCH", json: { title: "Greeting" } })).json() as { think: boolean; title: string };
    assert.deepEqual([renamed.title, renamed.think], ["Greeting", true]);
  } finally { t.cleanup(); o.close(); }
});
