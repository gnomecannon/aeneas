import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHub } from "./helpers.js";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hostScript, hostSensorTick, parseHostOutput, parseHostReport, sensorHosts, storeHostValues, worthKeeping } from "../src/hostsensors.js";
import { diskSpace, readingLabel } from "@everythingapp/shared";
import { readingsSince, sensorByName } from "../src/sensors.js";
import type { Host } from "../src/ai/hosts.js";

const LINUX_OUT = [
  "cpu 15.3",
  "mem 22.8",
  "disk / 88",
  "disk /mnt/b 97",
  "temp coretemp 33000",
  "temp nvme 27850",
  "temp nvme 36900",
  "gpu 0, 26, 19682, 24576",
  "pool storage-pool\t24%\tDEGRADED",
  "some other line",
].join("\n");

test("a host's script output becomes named values with units", () => {
  const v = Object.fromEntries(parseHostOutput("core", LINUX_OUT).map((x) => [x.name, `${x.value}${x.unit}`]));
  assert.deepEqual(v, {
    "core.cpu.used": "15.3%", "core.memory.used": "22.8%",
    "core.disk.root.used": "88%", "core.disk.mnt-b.used": "97%", "core.cpu.temp": "33°C", "core.nvme0.temp": "27.9°C", "core.nvme1.temp": "36.9°C",
    "core.gpu0.temp": "26°C", "core.gpu0.vram": "80.1%", "core.zfs.storage-pool.pool": "24%", "core.zfs.storage-pool.healthy": "0",
  });
  const win = parseHostOutput("desk-pc", "cpu 54\r\nmem 33.8\r\ndisk C 67.9\r\ndisk D 89.8\r\ngpu 0, 34, 3720, 24564\r\n");
  assert.deepEqual(win.map((x) => x.name), ["desk-pc.cpu.used", "desk-pc.memory.used", "desk-pc.disk.c.used", "desk-pc.disk.d.used", "desk-pc.gpu0.temp", "desk-pc.gpu0.vram"]);
  assert.deepEqual(parseHostOutput("laptop", "disk / 90\n").map((x) => [x.name, x.value]), [["laptop.disk.root.used", 90]]);
  assert.deepEqual(parseHostOutput("pi3", ""), []);
});

test("a -wifi alias of a known host is not read twice", () => {
  const h = (name: string): Host => ({ name, aliases: [name], target: name, os: "linux", local: false, via: "" });
  assert.deepEqual(sensorHosts([h("core"), h("core-wifi"), h("pi3-wifi"), h("storage")]).map((x) => x.name), ["core", "pi3-wifi", "storage"]);
});

test("host values make sensors with thresholds, alert on a full disk or a degraded pool, and keep few readings", () => {
  const t = makeHub();
  try {
    const at = (min: number) => new Date(Date.UTC(2026, 10, 3, 5, min));
    storeHostValues(t.hub, "core", parseHostOutput("core", LINUX_OUT), at(0));
    const disk = sensorByName(t.hub, "core.disk.mnt-b.used")!;
    assert.equal(disk.fields.max, 90);
    assert.equal(disk.fields.location, "core");
    assert.equal(disk.fields.state, "high");
    assert.equal(sensorByName(t.hub, "core.zfs.storage-pool.healthy")!.fields.state, "low");
    assert.equal(sensorByName(t.hub, "core.gpu0.vram")!.fields.max, undefined, "GPU memory is shown, never alerted on");
    // CPU and memory are shown with no threshold: a game or a build fills them for a while and that is fine.
    storeHostValues(t.hub, "core", [{ name: "core.cpu.used", value: 99, unit: "%" }, { name: "core.memory.used", value: 97, unit: "%" }], at(1));
    for (const name of ["core.cpu.used", "core.memory.used"]) {
      const s = sensorByName(t.hub, name)!;
      assert.equal(s.fields.max, undefined, name);
      assert.equal(s.fields.unit, "%", name);
      assert.equal(s.fields.state, "ok", name);
    }

    // The owner's own threshold stays; a small move within the hour is not stored, a big one or a new state is.
    t.hub.store.patch(disk.id, { max: 98 });
    const value = (n: number) => ({ name: "core.disk.mnt-b.used", value: n, unit: "%" });
    assert.equal(worthKeeping(sensorByName(t.hub, "core.disk.mnt-b.used"), value(97.5), at(10)), true, "the state changes to ok under the owner's 98");
    storeHostValues(t.hub, "core", [value(97.5)], at(10));
    assert.equal(sensorByName(t.hub, "core.disk.mnt-b.used")!.fields.max, 98);
    assert.equal(storeHostValues(t.hub, "core", [value(97.8)], at(20)), 0);
    assert.equal(storeHostValues(t.hub, "core", [value(99)], at(30)), 1);
    assert.equal(storeHostValues(t.hub, "core", [value(99.2)], at(95)), 1, "an hour after the last reading");
    assert.deepEqual(readingsSince(t.hub, "core.disk.mnt-b.used", at(-1)).map((p) => p.value), [97, 97.5, 99, 99.2]);
  } finally { t.cleanup(); }
});

/** A QNAP's report: its data volume beside the firmware's own small areas, as its df lists them (1.0.40). */
const NAS_OUT = [
  "cpu 2.4", "mem 71.8",
  "disk /mnt/HDA_ROOT 36", "size 180128 314572 505300 /mnt/HDA_ROOT",
  "disk /mnt/pool1 0", "size 232 360296 360528 /mnt/pool1",
  "disk /share/CACHEDEV1_DATA 59", "size 2097503624 1437842928 3535887224 /share/CACHEDEV1_DATA",
  "disk /mnt/ext 72", "size 306300 120360 426660 /mnt/ext",
  "disk /mnt/ext/opt/FileStation6 47", "size 25752 29528 55280 /mnt/ext/opt/FileStation6",
].join("\n");

test("a disk's size comes with its reading, and a NAS's small system areas are left out", () => {
  const r = parseHostReport("nas", NAS_OUT);
  assert.deepEqual(r.values.map((v) => v.name), ["nas.cpu.used", "nas.memory.used", "nas.disk.share-cachedev1-data.used"]);
  assert.deepEqual(r.small, ["nas.disk.mnt-hda-root.used", "nas.disk.mnt-pool1.used", "nas.disk.mnt-ext.used", "nas.disk.mnt-ext-opt-filestation6.used"]);
  const data = r.values[2];
  assert.deepEqual(data.size, { used: 2097503624 * 1024, free: 1437842928 * 1024, total: 3535887224 * 1024 });
  assert.equal(readingLabel(data.name, "nas"), "Data volume 1");
  assert.equal(readingLabel("box.disk.volume2.used", "box"), "Volume 2");
  assert.equal(diskSpace(data.size), "1.5 TB free of 3.6 TB");
  // A pool says its bytes; a script from before 1.0.40 (no size lines) still reads, with no size.
  const pool = parseHostReport("core", "pool vault\t24\tONLINE\t4000000000000\t960000000000\t3040000000000\n").values[0];
  assert.deepEqual(pool.size, { used: 960000000000, free: 3040000000000, total: 4000000000000 });
  assert.equal(parseHostReport("laptop", "disk / 90\n").values[0].size, undefined);
});

test("a NAS's small system areas lose their sensors and the data volume keeps its size", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "nas", ssh: "jamie@10.0.0.6" }]));
    // Sensors from before 1.0.40, when the system areas were read as disks.
    storeHostValues(t.hub, "nas", parseHostOutput("nas", NAS_OUT.split("\n").filter((l) => !l.startsWith("size")).join("\n")), new Date("2026-12-10T09:00:00Z"));
    assert.ok(sensorByName(t.hub, "nas.disk.mnt-ext.used"));
    const run = async () => ({ code: 0, stdout: NAS_OUT, stderr: "" });
    await hostSensorTick(t.hub, run as never, new Date("2026-12-10T10:00:00Z"));
    for (const n of ["nas.disk.mnt-ext.used", "nas.disk.mnt-hda-root.used", "nas.disk.mnt-pool1.used", "nas.disk.mnt-ext-opt-filestation6.used"]) assert.equal(sensorByName(t.hub, n), null, n);
    const data = sensorByName(t.hub, "nas.disk.share-cachedev1-data.used")!;
    assert.equal(diskSpace(data.fields.size as never), "1.5 TB free of 3.6 TB", "the size is kept even when the percent did not move");
  } finally { t.cleanup(); }
});

/** The script for this machine's OS, run here the way the hub runs it on a machine: it has to print CPU and memory. */
test("the Linux or Mac script runs and reports CPU and memory use", { skip: process.platform !== "linux" && process.platform !== "darwin" }, async () => {
  const { remote, stdin } = hostScript(process.platform === "darwin" ? "macos" : "linux");
  const out = await new Promise<string>((resolve, reject) => {
    const child = execFile("sh", ["-c", remote], { timeout: 20_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
    child.stdin!.end(stdin);
  });
  const v = new Map(parseHostOutput("here", out).map((x) => [x.name, x.value]));
  for (const name of ["here.cpu.used", "here.memory.used"]) {
    const n = v.get(name);
    assert.ok(n !== undefined && n >= 0 && n <= 100, `${name} from:\n${out}`);
  }
  assert.ok([...v.keys()].some((k) => k.startsWith("here.disk.")), `a disk from:\n${out}`);
});

test("a machine that turns the hub's key away gets the hub's own sign in, then is read again at once", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "nas", ssh: "jamie@10.0.0.6" }, { name: "laptop", ssh: "jamie@10.0.0.7" }]));
    let nasKey = false;
    const run = async (target: string) => {
      if (target === "jamie@10.0.0.7") return { code: 255, stdout: "", stderr: "ssh: connect to host 10.0.0.7 port 22: Operation timed out" };
      return nasKey ? { code: 0, stdout: "cpu 3\nmem 40\n", stderr: "" } : { code: 255, stdout: "", stderr: "jamie@10.0.0.6: Permission denied (publickey,password,keyboard-interactive)." };
    };
    const asked: string[] = [];
    const repair = async (_hub: unknown, h: Host, error: string) => { asked.push(`${h.name}: ${error}`); nasKey = true; return "repaired" as const; };
    const out = await hostSensorTick(t.hub, run as never, new Date("2026-12-20T10:00:00Z"), repair as never);
    assert.deepEqual(asked, ["nas: jamie@10.0.0.6: Permission denied (publickey,password,keyboard-interactive)."], "only the key refusal, not a machine that is off");
    const nas = out.find((x) => x.host === "nas")!;
    assert.equal(nas.sign_in, "repaired");
    assert.ok(nas.values > 0, "read again right after the key went back");
    assert.equal(out.find((x) => x.host === "laptop")!.sign_in, undefined);
  } finally { t.cleanup(); }
});
