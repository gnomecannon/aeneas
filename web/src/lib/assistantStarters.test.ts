import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ASSISTANT_INTRO, ASSISTANT_STARTERS, chatPickerLabel, showsStarters } from "./assistantStarters";
import { enterShortcut } from "./keyboardHints";

const swift = fs.readFileSync(path.join(__dirname, "../../../apple/Packages/EACore/Sources/EACore/AssistantStarters.swift"), "utf8");

describe("assistant starters", () => {
  it("offers four, and only Add a task waits in the box", () => {
    expect(ASSISTANT_STARTERS.map((s) => s.label)).toEqual(["What's on today?", "What should I do next?", "Add a task", "What did I capture this week?"]);
    expect(ASSISTANT_STARTERS.filter((s) => !s.sends).map((s) => s.prompt)).toEqual(["Add a task: "]);
    for (const s of ASSISTANT_STARTERS.filter((x) => x.sends)) expect(s.prompt).toBe(s.label);
  });

  it("says the same on the iPhone, iPad and Mac, in plain words", () => {
    const labels = [...swift.matchAll(/AssistantStarter\(label: "([^"]+)", prompt: "([^"]+)", sends: (true|false)/g)].map((m) => ({ label: m[1], prompt: m[2], sends: m[3] === "true" }));
    expect(labels).toEqual(ASSISTANT_STARTERS.map((s) => ({ label: s.label, prompt: s.prompt, sends: s.sends })));
    expect(swift).toContain(`"${ASSISTANT_INTRO}"`);
    for (const t of [ASSISTANT_INTRO, ...ASSISTANT_STARTERS.map((s) => s.label)]) expect(t).not.toMatch(/[–—!]/);
  });

  it("shows only in an empty chat with a model and no reply on its way", () => {
    const empty = { messages: [] };
    const idle = { busy: false, working: false, noModel: false };
    expect(showsStarters(empty, idle)).toBe(true);
    expect(showsStarters({ messages: [{}] }, idle)).toBe(false);
    expect(showsStarters(undefined, idle)).toBe(false);
    expect(showsStarters(empty, { ...idle, busy: true })).toBe(false);
    expect(showsStarters(empty, { ...idle, working: true })).toBe(false);
    // The Set up a model card comes first: every starter would fail without a model.
    expect(showsStarters(empty, { ...idle, noModel: true })).toBe(false);
  });
});

describe("chat picker", () => {
  it("is named after the open chat, or New chat", () => {
    expect(chatPickerLabel("Backup on the NAS")).toBe("Backup on the NAS");
    expect(chatPickerLabel(undefined)).toBe("New chat");
    expect(chatPickerLabel("  ")).toBe("New chat");
    const long = chatPickerLabel("Why does the backup on the big machine keep failing every night");
    expect(long.length).toBeLessThanOrEqual(28);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("shortcut words", () => {
  it("names the keys as the keyboard does", () => {
    expect(enterShortcut(true)).toBe("Command-Return");
    expect(enterShortcut(false)).toBe("Ctrl+Enter");
  });
});
