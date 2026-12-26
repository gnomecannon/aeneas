import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeHub } from "./helpers.js";
import { forgetGoneGuests, hostSensorTick, markMissing, MISSING_TICKS, parseHostOutput, storeHostValues, TEMPORARY_DISK_MS } from "../src/hostsensors.js";
import { sensorByName } from "../src/sensors.js";
import { readMachineInfo, updateMachineInfo } from "../src/machineinfo.js";
import type { NotifyEvent } from "../src/bus.js";

// 2026-12-26: a volume mounted on a Proxmox host for one minute, to copy an archive, made a disk sensor at the reading
// that minute, and it then stayed "stale" in Today and Tech; a VM destroyed the same night stayed in Tech as stopped.

test("a disk mounted for a while goes without an alert; one that was there for days goes stale", () => {
  const t = makeHub();
  try {
    const notes: NotifyEvent[] = [];
    t.hub.bus.on("notify", (e) => { if (e.kind === "sensor") notes.push(e); });
    const start = new Date();
    storeHostValues(t.hub, "pve", parseHostOutput("pve", "cpu 3\nmem 20\ndisk / 56\ndisk /root/vm-review/archive 73\ndisk /mnt/data 40\n"), start);
    const rest = parseHostOutput("pve", "cpu 3\nmem 20\ndisk / 56\ndisk /mnt/data 40\n");
    const soon = new Date(start.getTime() + 3600_000);
    for (let i = 0; i < MISSING_TICKS; i++) assert.deepEqual(markMissing(t.hub, "pve", rest, soon), []);
    assert.equal(sensorByName(t.hub, "pve.disk.root-vm-review-archive.used"), null, "the mount's sensor went");
    assert.equal(notes.length, 0, "and nobody was told");

    // A data disk the machine had for days that no longer mounts is still worth an alert.
    const later = new Date(start.getTime() + TEMPORARY_DISK_MS + 3600_000);
    const rootOnly = parseHostOutput("pve", "cpu 3\nmem 20\ndisk / 56\n");
    for (let i = 1; i < MISSING_TICKS; i++) markMissing(t.hub, "pve", rootOnly, later);
    assert.deepEqual(markMissing(t.hub, "pve", rootOnly, later), ["pve.disk.mnt-data.used"]);
    assert.equal(sensorByName(t.hub, "pve.disk.mnt-data.used")!.fields.state, "stale");
    assert.match(notes.at(-1)!.title, /pve\.disk\.mnt-data\.used stale/);

    // The same mount again later is a new sensor, not the old one back.
    storeHostValues(t.hub, "pve", parseHostOutput("pve", "disk /root/vm-review/archive 74\n"), later);
    assert.equal(sensorByName(t.hub, "pve.disk.root-vm-review-archive.used")!.fields.last_value, 74);
  } finally { t.cleanup(); }
});

test("a guest its Proxmox host no longer lists is forgotten with its readings; an empty list forgets nothing", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "pve", ssh: "root@10.0.0.9" }]));
    const vm = (id: number, name: string, status: string) => `pvevm ${JSON.stringify({ vmid: id, name, status, cpu: 0.05, cpus: 2 })}`;
    let out = ["cpu 2", "mem 30", "disk / 50", vm(101, "dev", "running"), vm(925, "recovery", "running"), "pvelxc []"].join("\n");
    const run = async () => ({ code: 0, stdout: out, stderr: "" });
    await hostSensorTick(t.hub, run as never);
    updateMachineInfo(t.hub, "recovery", { category: "computer" });
    assert.equal(readMachineInfo(t.hub).recovery?.vm_of, "pve");
    assert.ok(sensorByName(t.hub, "recovery.cpu.used"));

    // The VM is destroyed: gone after MISSING_TICKS readings in a row, not at the first.
    out = ["cpu 2", "mem 30", "disk / 50", vm(101, "dev", "running"), "pvelxc []"].join("\n");
    for (let i = 1; i < MISSING_TICKS; i++) {
      await hostSensorTick(t.hub, run as never);
      assert.equal(readMachineInfo(t.hub).recovery?.vm_of, "pve");
    }
    await hostSensorTick(t.hub, run as never);
    const info = readMachineInfo(t.hub).recovery;
    assert.equal(info?.vm_of, undefined, "what the host said of it went");
    assert.equal(info?.category, "computer", "what was learned elsewhere stays");
    assert.equal(sensorByName(t.hub, "recovery.cpu.used"), null, "its readings went");
    assert.ok(sensorByName(t.hub, "dev.cpu.used"), "the guest still listed keeps its readings");

    // A guest the hub also reads itself loses only what the host said of it, never its own readings.
    storeHostValues(t.hub, "dev", parseHostOutput("dev", "cpu 9\nmem 40\n"), new Date());
    updateMachineInfo(t.hub, "dev", { vm_of: "pve", vm_state: "running" });
    for (let i = 0; i < MISSING_TICKS; i++) forgetGoneGuests(t.hub, "pve", [{ name: "other", vmid: 300, state: "running", container: false }], new Set(["dev"]));
    assert.equal(readMachineInfo(t.hub).dev?.vm_of, undefined);
    assert.ok(sensorByName(t.hub, "dev.cpu.used"), "its own reading stays");

    // A host that lists no guests at all (a failed listing, or none left) forgets nothing.
    updateMachineInfo(t.hub, "dev", { vm_of: "pve", vm_state: "running" });
    for (let i = 0; i < MISSING_TICKS + 1; i++) assert.deepEqual(forgetGoneGuests(t.hub, "pve", []), []);
    assert.equal(readMachineInfo(t.hub).dev?.vm_of, "pve");
  } finally { t.cleanup(); }
});
