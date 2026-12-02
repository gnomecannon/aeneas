/**
 * Questions offered in a new, empty chat, as the ChatGPT and Claude apps do, so a first message is one tap away. Each
 * is answered by the assistant's own tools (get_today, the task list, the diary). The same four, in the same order,
 * as `AssistantStarter.all` in the Apple apps (AssistantStarters.swift).
 */
export interface AssistantStarter {
  label: string;
  /** What goes in the message. */
  prompt: string;
  /** Sent at once, or put in the box for the person to finish (Add a task needs the task). */
  sends: boolean;
}

export const ASSISTANT_STARTERS: readonly AssistantStarter[] = [
  { label: "What's on today?", prompt: "What's on today?", sends: true },
  { label: "What should I do next?", prompt: "What should I do next?", sends: true },
  { label: "Add a task", prompt: "Add a task: ", sends: false },
  { label: "What did I capture this week?", prompt: "What did I capture this week?", sends: true },
];

/** The line above the starters. */
export const ASSISTANT_INTRO = "Ask anything. It can check and change your data.";

/**
 * Whether a chat shows the starters: nothing said in it yet, no reply on its way, and a model to answer. With no
 * model, the card that says to set one up is all there is, since every starter would fail.
 */
export function showsStarters(chat: { messages: readonly unknown[] } | undefined, opts: { busy: boolean; working: boolean; noModel: boolean }): boolean {
  return !!chat && chat.messages.length === 0 && !opts.busy && !opts.working && !opts.noModel;
}

/**
 * The chat picker's label: the chat's title, kept short enough for one line beside the other buttons. A chat with no
 * title yet is a new chat.
 */
export function chatPickerLabel(title: string | undefined, max = 28): string {
  const t = (title ?? "").trim() || "New chat";
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
