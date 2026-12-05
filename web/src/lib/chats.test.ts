import { describe, expect, it } from "vitest";
import type { ChatMsg } from "../sync/db";
import { HubClient } from "../sync/api";
import { chatBody, chatsGone, thinkFrom } from "./chats";

const msg: ChatMsg = { role: "user", content: "Why is the NAS fan loud?", at: "2026-11-16T10:00:00.000Z" };
const chat = (id: string, on_hub: boolean | undefined, messages: ChatMsg[] = [msg]) => ({ id, messages, ...(on_hub === undefined ? {} : { on_hub }) });

describe("chats the hub no longer lists", () => {
  it("keeps a chat whose first message never reached the hub, with what was typed in it", () => {
    // Sent while the hub was out of reach, then the window was switched: the hub's list does not have it.
    expect(chatsGone([chat("new", false)], new Set(["other"]), new Set())).toEqual([]);
  });

  it("removes a chat the hub had and no longer lists, deleted on another device", () => {
    expect(chatsGone([chat("old", true), chat("kept", true)], new Set(["kept"]), new Set())).toEqual(["old"]);
  });

  it("keeps a chat waiting on a reply and an empty new one", () => {
    expect(chatsGone([chat("waiting", true), chat("blank", false, [])], new Set(), new Set(["waiting"]))).toEqual([]);
  });

  it("goes by the old rule for a chat kept from before: with messages and not listed, it is gone", () => {
    expect(chatsGone([chat("before", undefined), chat("draft", undefined, [])], new Set(), new Set())).toEqual(["before"]);
  });
});

describe("Think harder", () => {
  const session = { id: "c1", allow_cloud: false, task_type: "auto" as const };

  it("goes with every turn of the chat, on or off", () => {
    expect(chatBody({ ...session, think: true }, { message: "Plan the swap" })).toEqual({ session_id: "c1", allow_cloud: false, think: true, message: "Plan the swap" });
    expect(chatBody({ ...session, think: false }, { approve_action_id: "a1" })).toMatchObject({ think: false, approve_action_id: "a1" });
    // A chat kept from before the switch existed says off, not nothing.
    expect(chatBody(session, { message: "Hi" })).toMatchObject({ think: false });
    expect(chatBody({ ...session, task_type: "troubleshoot", think: true }, { message: "Hi" })).toMatchObject({ task_type: "troubleshoot", think: true });
  });

  it("reads the chat's switch back from the hub, keeping this device's word for a hub that has none", () => {
    expect(thinkFrom({ think: true }, { think: false })).toBe(true);
    expect(thinkFrom({ think: false }, { think: true })).toBe(false);
    expect(thinkFrom({}, { think: true })).toBe(true);
    expect(thinkFrom({})).toBe(false);
  });

  it("is sent to the hub: switched in a chat it has, and with a turn", async () => {
    const asked: { method: string; path: string; body: unknown; timed: boolean }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      asked.push({ method: String(init.method), path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : undefined, timed: !!init.signal });
      const answer = new URL(url).pathname === "/ai/chat" ? { reply: "ok", model: "m", backend: "ollama", redactions: 0, rules_applied: [] } : { session_id: "c1", think: true };
      return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as ConstructorParameters<typeof HubClient>[1];
    const c = new HubClient({ hubUrl: "http://hub.test", token: "tok" }, fetchImpl);
    expect((await c.setAiSessionThink("c1", true)).think).toBe(true);
    await c.chat(chatBody({ ...session, think: true }, { message: "Plan the swap" }));
    expect(asked.map((a) => [a.method, a.path, a.body])).toEqual([
      ["PATCH", "/ai/sessions/c1", { think: true }],
      ["POST", "/ai/chat", { session_id: "c1", allow_cloud: false, think: true, message: "Plan the swap" }],
    ]);
  });
});
