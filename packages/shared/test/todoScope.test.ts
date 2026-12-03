import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TODO_SCOPES, defaultToday, inTodoScope, isTodoScope, readToday, todayMove, todayTodoWork, todayWithOrder, todayWithShown, todayWithTodoLists,
  todayWithTodoWork, todoScope, todoScopesShown, workSetUp,
} from "../src/index.ts";

// The same cases as the To do scope tests in EACore TodayBoardTests.swift: the two sides show the same tasks.

test("todo scope: the buttons are All, Personal and Work, in that order", () => {
  assert.deepEqual([...TODO_SCOPES], ["all", "personal", "work"]);
  assert.equal(isTodoScope("work"), true);
  assert.equal(isTodoScope("group:school"), false);
  assert.equal(isTodoScope(null), false);
});

test("todo scope: work is set up by the rule Tasks offers Work by", () => {
  // The hub's answer wins: on with nothing in Work yet, off whatever is here.
  assert.equal(workSetUp(true, false, false), true);
  assert.equal(workSetUp(false, true, true), false);
  // Before the answer, or offline: any task or Reminders list in Work.
  assert.equal(workSetUp(null, true, false), true);
  assert.equal(workSetUp(undefined, false, true), true);
  assert.equal(workSetUp(null, false, false), false);
});

test("todo scope: the buttons show only while work is set up and Work tasks on Today is on", () => {
  const on = defaultToday();
  const off = todayWithTodoWork(on, false);
  assert.equal(todoScopesShown(on, true), true);
  assert.equal(todoScopesShown(on, false), false, "no work set up");
  assert.equal(todoScopesShown(off, true), false, "switched off");
  assert.equal(todoScopesShown(todayWithTodoWork(off, true), true), true);
});

test("todo scope: the choice remembered, All at first, Personal without the buttons", () => {
  assert.equal(todoScope(null, true), "all", "nothing remembered yet");
  assert.equal(todoScope("personal", true), "personal");
  assert.equal(todoScope("work", true), "work");
  assert.equal(todoScope("group:school", true), "all", "a value this build does not know");
  for (const remembered of [null, "all", "personal", "work"]) assert.equal(todoScope(remembered, false), "personal", String(remembered));
});

test("todo scope: which tasks each choice holds", () => {
  assert.equal(inTodoScope("personal", "all"), true);
  assert.equal(inTodoScope("work", "all"), true);
  assert.equal(inTodoScope("personal", "personal"), true);
  assert.equal(inTodoScope("work", "personal"), false);
  assert.equal(inTodoScope("work", "work"), true);
  assert.equal(inTodoScope("personal", "work"), false);
  // A task that names no space is Personal.
  assert.equal(inTodoScope(undefined, "personal"), true);
  assert.equal(inTodoScope(undefined, "work"), false);
});

test("todo scope: Work tasks on Today is part of Today's setting, and every edit keeps it", () => {
  assert.equal(todayTodoWork(defaultToday()), true);
  assert.deepEqual(readToday({ order: [], hidden: [], todo_work: false }), { order: [], hidden: [], todo_work: false });
  assert.deepEqual(readToday({ order: [], hidden: [], todo_work: true }), { order: [], hidden: [], todo_work: true });
  assert.deepEqual(readToday({ order: [], hidden: [] }), { order: [], hidden: [] }, "absent says nothing");
  for (const bad of ["no", 0, null, ["work"]]) assert.equal(readToday({ order: [], hidden: [], todo_work: bad }), null, JSON.stringify(bad));
  const off = todayWithTodoWork(defaultToday(), false);
  assert.equal(todayTodoWork(off), false);
  assert.equal(todayMove(off, "coming", 0).todo_work, false);
  assert.equal(todayWithShown(off, "todo", false).todo_work, false);
  assert.equal(todayWithOrder(off, ["todo"]).todo_work, false);
  assert.equal(todayWithTodoLists(off, ["none"]).todo_work, false);
  assert.equal("todo_work" in todayMove(defaultToday(), "coming", 0), false, "an edit of a setting that says nothing adds nothing");
  // Switching it on again names it, so the hub hears the change.
  assert.equal(todayWithTodoWork(off, true).todo_work, true);
  assert.equal(todayWithTodoWork(todayWithTodoLists(defaultToday(), ["none"]), false).todo_lists?.join(), "none");
});
