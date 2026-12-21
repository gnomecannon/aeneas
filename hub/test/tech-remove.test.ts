import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeHub, type TestHub } from "./helpers.js";
import { techThings } from "../src/tech.js";
import { reportComputer } from "../src/hostsensors.js";
import { readMachineInfo } from "../src/machineinfo.js";
import { refuseToolCall } from "../src/ai/api-guard.js";

const hostsFile = (t: TestHub) => path.join(t.dir, "hosts.json");
const machines = (t: TestHub) => (JSON.parse(fs.readFileSync(hostsFile(t), "utf8")) as { name: string }[]).map((m) => m.name);
const names = (t: TestHub) => techThings(t.hub).map((x) => x.name);

/** A hub with its own machine (core) and a NAS with a check that is down, a reading, a change, fix notes and a purpose. */
function setup() {
  const t = makeHub();
  fs.writeFileSync(hostsFile(t), JSON.stringify([{ name: "core", local: true }, { name: "nas", ssh: "admin@nas" }, { name: "nas-wifi", ssh: "admin@nas-wifi" }]));
  const at = new Date().toISOString();
  const ping = t.hub.store.create("monitor", { name: "nas ping", type: "ping", target: "10.0.0.9", host: "nas", interval_s: 60, state: "down" }).id;
  const inc = t.hub.store.create("incident", { monitor_id: ping, name: "nas ping", opened_at: at }).id;
  const disk = t.hub.store.create("sensor", { name: "nas.disk.data.used", unit: "%", location: "nas", alert: true }).id;
  const change = t.hub.store.create("journal", { host: "nas", at, what: "Replaced the second drive", risk: "low", outcome: "done" }).id;
  const notes = t.hub.store.create("runbook", { host: "nas", title: "Fix notes: nas", body: "# nas\n", commands: [] }).id;
  const purpose = t.hub.store.create("fact", { category: "host", key: "host:nas", value: "Backups at night", source: "user", confidence: 1 }).id;
  return { t, ping, inc, disk, change, notes, purpose };
}

test("Remove takes a machine off Tech with its checks and readings; what was written stays", async () => {
  const { t, ping, inc, disk, change, notes, purpose } = setup();
  try {
    assert.ok(names(t).includes("nas"));
    const r = await t.api("/tech/things/nas/remove", { method: "POST" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { name: "nas", checks: 1, readings: 1, machine: true });

    assert.deepEqual(machines(t), ["core"], "out of Machines, with its -wifi twin, so the hub no longer reads it or runs commands there");
    assert.ok(t.hub.store.get(ping)?.deleted_at, "its check is deleted");
    assert.ok(t.hub.store.get(inc)?.fields.closed_at, "and its open incident closes");
    assert.ok(t.hub.store.get(disk)?.deleted_at, "its reading is deleted");
    for (const id of [change, notes, purpose]) assert.ok(!t.hub.store.get(id)?.deleted_at, "history, fix notes and purpose stay");
    assert.ok(!names(t).includes("nas"), "and they bring no card back");
    assert.deepEqual(readMachineInfo(t.hub).nas, { removed_at: readMachineInfo(t.hub).nas.removed_at });
    assert.ok(names(t).includes("core"));
  } finally { t.cleanup(); }
});

test("the hub's own machine and places stay; a name Tech does not know is a 404", async () => {
  const { t } = setup();
  try {
    t.hub.store.create("sensor", { name: "garage_freezer", unit: "°C", location: "Garage", alert: true });
    assert.equal((await t.api("/tech/things/core/remove", { method: "POST" })).status, 409);
    assert.equal((await t.api("/tech/things/garage/remove", { method: "POST" })).status, 409);
    assert.equal((await t.api("/tech/things/nothing-here/remove", { method: "POST" })).status, 404);
    assert.deepEqual(machines(t), ["core", "nas", "nas-wifi"], "nothing changed");
  } finally { t.cleanup(); }
});

test("a removed machine is back once a check is made for it or it is listed in Machines again", async () => {
  const { t } = setup();
  try {
    await t.api("/tech/things/nas/remove", { method: "POST" });
    t.hub.store.create("monitor", { name: "nas web", type: "http", target: "http://nas:8080", host: "nas", interval_s: 60 });
    assert.ok(names(t).includes("nas"), "a new check brings it back");
    assert.equal(readMachineInfo(t.hub).nas, undefined);

    await t.api("/tech/things/nas/remove", { method: "POST" });
    assert.ok(!names(t).includes("nas"));
    const put = await t.api("/machines", { method: "PUT", json: { machines: [{ name: "core", local: true }, { name: "nas", ssh: "admin@nas" }] } });
    assert.equal(put.status, 200);
    assert.ok(names(t).includes("nas"), "listed again in Machines");
    assert.equal(readMachineInfo(t.hub).nas, undefined);
  } finally { t.cleanup(); }
});

test("a computer that reports itself stays away until its app is turned on again there", async () => {
  const t = makeHub();
  try {
    const output = "os=Windows 11 Pro\ncpu=12\nmem=40\n";
    reportComputer(t.hub, "dev-1", { name: "desk-pc", output });
    assert.ok(names(t).includes("desk-pc"));
    const r = (await (await t.api("/tech/things/desk-pc/remove", { method: "POST" })).json()) as { readings: number };
    assert.ok(!names(t).includes("desk-pc"));

    const dropped = reportComputer(t.hub, "dev-1", { name: "desk-pc", output });
    assert.deepEqual(dropped, { name: "desk-pc", read_by_hub: false, kept: 0, removed: true }, "its reports are dropped, and the app is told");
    assert.ok(!names(t).includes("desk-pc"));
    const live = t.hub.store.list({ kind: "sensor", limit: 100 }).filter((s) => String(s.fields.location) === "desk-pc");
    assert.equal(live.length, 0, `none of its ${r.readings} readings came back`);

    const back = reportComputer(t.hub, "dev-1", { name: "desk-pc", output, add: true });
    assert.equal(back.removed, undefined);
    assert.ok(names(t).includes("desk-pc"), "turned on again in its app, it is back");
  } finally { t.cleanup(); }
});

test("a service is removed with its checks", async () => {
  const t = makeHub();
  try {
    const tls = t.hub.store.create("monitor", { name: "Blog certificate", type: "tls", target: "https://blog.example.com", interval_s: 3600 }).id;
    const r = (await (await t.api("/tech/things/blog.example.com/remove", { method: "POST" })).json()) as { checks: number; machine: boolean };
    assert.deepEqual([r.checks, r.machine], [1, false]);
    assert.ok(t.hub.store.get(tls)?.deleted_at);
    assert.ok(!names(t).includes("blog.example.com"));
  } finally { t.cleanup(); }
});

test("the assistant cannot remove anything from Tech", () => {
  assert.ok(refuseToolCall("POST", "/tech/things/nas/remove"));
  assert.equal(refuseToolCall("GET", "/ops"), null);
});
