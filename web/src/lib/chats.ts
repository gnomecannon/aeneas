import type { ChatSession } from "../sync/db";

/**
 * The chats to remove from this device once the hub has listed its own: one the hub had and no longer lists was
 * deleted on another device. A chat the hub never had stays, even with a message in it: sent while the hub was out
 * of reach, that message is the only copy of what was typed. A chat waiting on a reply stays too. A chat kept from
 * before the hub's having it was recorded goes by the old rule: with messages and not listed, it is gone.
 */
export function chatsGone(local: Pick<ChatSession, "id" | "messages" | "on_hub">[], listed: Set<string>, waiting: Set<string>): string[] {
  return local.filter((c) => !listed.has(c.id) && !waiting.has(c.id) && (c.on_hub ?? c.messages.length > 0)).map((c) => c.id);
}

/**
 * The body of one chat turn. Think harder goes with every turn of the chat, on or off, so the hub keeps the switch
 * with the chat and another device opening it shows the same; a turn that says nothing would get the hub's default.
 */
export function chatBody(session: Pick<ChatSession, "id" | "allow_cloud" | "task_type" | "think">, body: Record<string, unknown>): Record<string, unknown> {
  return { session_id: session.id, allow_cloud: session.allow_cloud, think: session.think === true, ...(session.task_type !== "auto" ? { task_type: session.task_type } : {}), ...body };
}

/** The switch for a chat read from the hub: the hub's word when it has one (an older hub has none), else this device's. */
export function thinkFrom(hub: { think?: boolean }, prev?: Pick<ChatSession, "think">): boolean {
  return typeof hub.think === "boolean" ? hub.think : prev?.think === true;
}
