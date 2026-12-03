import "fake-indexeddb/auto";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { keepSources } from "../lib/sources";
import { TASK_GROUP_TEXT } from "../components/TaskGroupEditor";
import { STATUS_LABEL, Tasks, WORK_NOTE, asToDo } from "./Tasks";

const TODO = { key: "icloud:iCloud/To-Do", title: "To-Do", account: "iCloud", kind: "icloud", on: true, space: "personal" as const };
const HOMEWORK = { key: "exchange:School/Homework", title: "Homework", account: "School", kind: "exchange", on: true, space: "work" as const };
const SCHOOL = { id: "school", name: "School", lists: [HOMEWORK.key] };
const src = fs.readFileSync(path.join(__dirname, "Tasks.tsx"), "utf8");
const swift = fs.readFileSync(path.join(__dirname, "../../../apple/EverythingApp/Views/TasksView.swift"), "utf8");

describe("Tasks, as Things and Reminders lay one out", () => {
  afterEach(() => keepSources(null));

  it("ends To do with a New task row, shown while To do is empty, and no add box above the lists", () => {
    const html = renderToStaticMarkup(createElement(Tasks));
    expect(html).toMatch(/<h3>To do<\/h3><div class="list"><form class="item new-task">/);
    expect(html).not.toMatch(/<h3>(Next|Inbox)/);
    expect(html).toContain('placeholder="New task" aria-label="New task" value=""');
    expect(html).not.toContain("goes to next");
  });

  it("shows one To do list: no Inbox section or status, and a task left in the old Inbox is in To do", () => {
    // Inbox and Next became one list, To do, on 2026-12-03; the hub moves old Inbox tasks, and until it has, they show.
    expect(Object.values(STATUS_LABEL)).toEqual(["Doing", "To do", "Scheduled", "Set aside", "Done"]);
    const stray = { id: "t1", kind: "task", space: "personal", created_at: "", updated_at: "", deleted_at: null, fields: { title: "Call Jamie", status: "inbox", order: 4 }, field_ts: {} } as never;
    expect(asToDo(stray).fields).toEqual({ title: "Call Jamie", status: "next", order: 4 });
    const kept = { ...(stray as object), fields: { title: "Call Alex", status: "parked", order: 1 } } as never;
    expect(asToDo(kept)).toBe(kept);
  });

  it("keeps what goes where behind an info button beside the switch, closed at first", () => {
    keepSources({ lists: [TODO, HOMEWORK], groups: [SCHOOL] } as never);
    const html = renderToStaticMarkup(createElement(Tasks));
    expect(html).not.toContain(TASK_GROUP_TEXT.note);
    expect(html).not.toContain("Work holds");
    // Shown while Work or a group is there to explain; the note opens in place under the switch.
    expect(src).toContain('className="info-btn" aria-expanded={aboutOpen} aria-controls="tasks-scope-about"');
    expect(src).toContain("const scopeNote = group ? TASK_GROUP_TEXT.note : workShown ? WORK_NOTE : null;");
    expect(src).toContain('{aboutOpen && choices > 1 && scopeNote && <div id="tasks-scope-about" className="muted small">{scopeNote}</div>}');
  });

  it("says the same about Work as the Apple apps", () => {
    expect(swift).toContain(`static let work = ${JSON.stringify(WORK_NOTE)}`);
  });
});
