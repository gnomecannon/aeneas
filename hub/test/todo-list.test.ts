import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHub } from "./helpers.js";
import { ctxFor } from "./ai-helpers.js";
import { runTool } from "../src/ai/tools.js";
import { createHub } from "../src/hub.js";
import { loadConfig } from "../src/config.js";

// Since 2026-12-03 Inbox and Next are one list, To do (status next). Nothing is made in the old Inbox any more, and
// whatever is written there (an app from before, old data) lands at the end of To do.

const api = (t: ReturnType<typeof makeHub>) => async (method: string, p: string, body?: unknown) => {
  const res = await t.app.request(p, { method, headers: { authorization: `Bearer ${t.hub.cfg.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, data: await res.json().catch(() => null) };
};

test("to do: a task written with status inbox, made or changed, goes to the end of To do", async () => {
  const t = makeHub();
  try {
    t.hub.store.create("task", { title: "Water the plants", status: "next", order: 1 });
    t.hub.store.create("task", { title: "Call Jamie", status: "next", order: 5 });
    t.hub.store.create("task", { title: "Old done one", status: "done", order: 900 });
    const made = t.hub.store.create("task", { title: "Buy stamps", status: "inbox", order: 0 });
    assert.deepEqual([made.fields.status, made.fields.order], ["next", 6], "after the highest in To do, done tasks not counted");

    const waiting = t.hub.store.create("task", { title: "Pay Robin back", status: "scheduled", order: 2, remind_at: "2030-01-01T09:00:00.000Z", friction: "none" });
    const moved = t.hub.store.patch(waiting.id, { status: "inbox" });
    assert.deepEqual([moved.fields.status, moved.fields.order], ["next", 7]);

    // An app from before 2026-12-03 pushes a new task in its Inbox, as the iPhone did for a Reminders item with no time.
    const ts = new Date().toISOString();
    const push = await t.api("/sync/push", { method: "POST", json: { device_id: "old-iphone", patches: [{ id: "6f1c1d2e-0000-4000-8000-000000000001", kind: "task", ts, create: true, fields: { title: "Dish soap", status: "inbox", order: 1 } }] } });
    assert.equal(push.status, 200, await push.clone().text());
    const pushed = t.hub.store.get("6f1c1d2e-0000-4000-8000-000000000001")!;
    assert.deepEqual([pushed.fields.status, pushed.fields.order], ["next", 8]);
    assert.equal(t.hub.store.listWhere("task", [{ key: "status", is: "inbox" }]).length, 0, "nothing is kept in the old Inbox");

    // A task already in To do that an old app sends as inbox again keeps its place.
    const kept = t.hub.store.patch(made.id, { status: "inbox", title: "Buy stamps and envelopes" });
    assert.deepEqual([kept.fields.status, kept.fields.order], ["next", 6]);
  } finally { t.cleanup(); }
});

test("to do: the assistant adds tasks at the end of To do and reads inbox as To do", async () => {
  const t = makeHub();
  try {
    t.hub.store.create("task", { title: "Water the plants", status: "next", order: 3 });
    const ctx = ctxFor(t);
    const made = JSON.parse((await runTool(api(t), { name: "create_task", arguments: { title: "Order a new filter", status: "inbox" } }, ctx)).text);
    const task = t.hub.store.get(made.data?.id ?? made.id)!;
    assert.deepEqual([task.fields.status, task.fields.order], ["next", 4]);
    const listed = JSON.parse((await runTool(api(t), { name: "list_items", arguments: { kind: "task", status: "inbox" } }, ctx)).text);
    const titles = JSON.stringify(listed);
    assert.match(titles, /Order a new filter/);
    assert.match(titles, /Water the plants/);
  } finally { t.cleanup(); }
});

test("to do: a capture filed as a task goes to the end of To do", async () => {
  const t = makeHub();
  try {
    t.hub.store.create("task", { title: "Water the plants", status: "next", order: 41 });
    const cap = t.hub.store.create("capture", { text: "call the vet about Pepper", source: "api", processed: false });
    const res = await t.api(`/capture/${cap.id}/convert`, { method: "POST", json: { kind: "task" } });
    assert.equal(res.status, 201, await res.clone().text());
    const task = t.hub.store.list({ kind: "task" }).find((x) => x.fields.title === "call the vet about Pepper")!;
    assert.deepEqual([task.fields.status, task.fields.order], ["next", 42]);
  } finally { t.cleanup(); }
});

test("to do: on start the hub moves tasks left in the old Inbox to the end of To do, oldest first, once", async () => {
  const t = makeHub();
  try {
    const s = t.hub.store;
    s.create("task", { title: "Water the plants", status: "next", order: 2 });
    // Old data: tasks stored in the Inbox before this hub (written past the conversion, as an older hub kept them).
    const older = s.create("task", { title: "Renew the passport", status: "next", order: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const newer = s.create("task", { title: "Fix the gate", status: "next", order: 0 });
    s.patchSilent(older.id, { status: "inbox", order: 1700000000000 });
    s.patchSilent(newer.id, { status: "inbox", order: 5 });
    assert.equal(s.listWhere("task", [{ key: "status", is: "inbox" }]).length, 2);
    t.hub.close();

    const hub2 = createHub(loadConfig({ ...t.hub.cfg } as never));
    try {
      const a = hub2.store.get(older.id)!, b = hub2.store.get(newer.id)!;
      assert.deepEqual([a.fields.status, a.fields.order], ["next", 3], "the oldest first, after what was in Next");
      assert.deepEqual([b.fields.status, b.fields.order], ["next", 4]);
      const seq = hub2.store.seq();
      assert.equal(hub2.store.migrateInboxTasks(), 0, "a second run finds nothing");
      assert.equal(hub2.store.seq(), seq, "and writes nothing");
    } finally { hub2.close(); }
  } finally { t.cleanup(); }
});
