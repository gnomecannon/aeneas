import { describe, expect, it } from "vitest";
import type { Entity } from "@everythingapp/shared";
import type { SensorRow } from "../sync/api";
import { ackLine, fixFailedLine, type OpsMonitor } from "./ops";
import { TONE_DOT, canRemove, checksLine, identityLine, lookTone, machineBars, machineFromInput, machineSections, needsALook, readingLabel, readingValue, removeWords, signInLine, targetHost, techLight, thingStatus, unacknowledged, watchedLine, type Thing } from "./tech";

const now = new Date("2026-11-19T21:00:00Z");
const ent = (id: string, kind: string, fields: Record<string, unknown>): Entity =>
  ({ id, kind, space: "personal", created_at: "", updated_at: "", deleted_at: null, fields, field_ts: {} }) as unknown as Entity;
const mon = (id: string, fields: Record<string, unknown>): OpsMonitor => ({ ...ent(id, "monitor", fields), incident_open: null }) as OpsMonitor;
const sensor = (name: string, f: Partial<SensorRow> = {}): SensorRow => ({ id: name, name, unit: "%", last_value: 50, last_at: "2026-11-19T20:55:00Z", state: "ok", series_24h: [], ...f });

const deskPc: Thing = { name: "desk-pc", label: "desk-pc", kind: "machine", monitors: ["p1", "o1", "b1"], sensors: ["desk-pc.cpu.used", "desk-pc.memory.used", "desk-pc.disk.c.used", "desk-pc.disk.p.used"], reachable: true, os: "windows" };
const pve2: Thing = { name: "pve2", label: "pve2", kind: "machine", monitors: ["x1"], sensors: [], reachable: false };
const garage: Thing = { name: "garage", label: "Garage", kind: "place", monitors: [], sensors: ["garage_freezer"], reachable: false };
const core: Thing = { name: "core", label: "core", kind: "machine", monitors: [], sensors: [], reachable: true, hub: true };

const monitors = [
  mon("p1", { name: "desk-pc ping", type: "ping", state: "up" }),
  mon("o1", { name: "Ollama", type: "http", state: "up" }),
  mon("b1", { name: "Desk-pc backup", type: "backup", state: "up" }),
  mon("x1", { name: "pve2 Proxmox", type: "tcp", state: "down", last_error: "no connection within 5 s" }),
];
const sensors = [
  sensor("desk-pc.cpu.used", { last_value: 54 }),
  sensor("desk-pc.memory.used", { last_value: 33.8 }),
  sensor("desk-pc.disk.c.used", { last_value: 89.3, max: 90 }),
  sensor("desk-pc.disk.p.used", { last_value: 90.3, max: 90, state: "high" }),
  sensor("garage_freezer", { unit: "°F", last_value: 2, max: 10 }),
];
const M = new Map(monitors.map((m) => [m.id, m]));
const S = new Map(sensors.map((s) => [s.name, s]));

describe("Tech things", () => {
  it("names a machine typed as user@host after the host, keeping the SSH target as typed", () => {
    expect(machineFromInput(" robin@10.0.0.16 ")).toEqual({ name: "10.0.0.16", ssh: "robin@10.0.0.16" });
    expect(machineFromInput("NAS")).toEqual({ name: "nas", ssh: "NAS" });
    expect(machineFromInput("me@nas:2222")).toEqual({ name: "nas", ssh: "me@nas:2222" });
    expect(machineFromInput("")).toBeNull();
    expect(machineFromInput("me@")).toBeNull();
  });

  it("splits machines by the kind of device they said they are, the rest under Not identified", () => {
    const m = (name: string, category?: Thing["category"]): Thing => ({ name, label: name, kind: "machine", monitors: [], sensors: [], reachable: false, ...(category ? { category } : {}) });
    expect(machineSections([m("gw", "network"), m("pc", "computer"), m("x"), m("cam", "camera")]).map((x) => [x.title, x.things.map((t) => t.name)])).toEqual([
      ["Computers", ["pc"]],
      ["Network", ["gw"]],
      ["Cameras", ["cam"]],
      ["Not identified", ["x"]],
    ]);
    expect(identityLine({ ...m("dc1"), os_name: "Windows Server 2022 Standard", vm_of: "pve", vm_state: "running" })).toBe("Windows Server 2022 Standard, virtual machine on pve");
    expect(identityLine({ ...m("dc2"), vm_of: "pve", vm_state: "stopped" })).toBe("virtual machine on pve");
    expect(identityLine(m("x"))).toBe("");
    expect(identityLine({ ...m("p", "printer"), model: "HP LaserJet Pro M404" })).toBe("HP LaserJet Pro M404");
  });

  it("reads a check's host from its target, as the hub does", () => {
    expect(targetHost("tcp", "pve2:8006")).toBe("pve2");
    expect(targetHost("http", "http://127.0.0.1:8787/health")).toBe("127.0.0.1");
    expect(targetHost("backup", "linux:me@nas#verify")).toBe("nas");
    expect(targetHost("tcp", "[fd7a::1]:22")).toBe("fd7a::1");
  });

  it("names readings as people say them", () => {
    expect(readingLabel("core.disk.root.used", "core")).toBe("Disk /");
    expect(readingLabel("desk-pc.disk.p.used", "desk-pc")).toBe("Disk P:");
    expect(readingLabel("core.disk.mnt-b.used", "core")).toBe("Disk mnt-b");
    expect(readingLabel("core.cpu.used", "core")).toBe("CPU");
    expect(readingLabel("core.memory.used", "core")).toBe("Memory");
    expect(readingLabel("core.cpu.temp", "core")).toBe("CPU temperature");
    expect(readingLabel("storage.nvme0.temp", "storage")).toBe("NVMe 1 temperature");
    expect(readingLabel("core.gpu0.temp", "core")).toBe("GPU temperature");
    expect(readingLabel("core.gpu1.vram", "core")).toBe("GPU 2 memory");
    expect(readingLabel("storage.zfs.storage-pool.pool", "storage")).toBe("Pool storage-pool");
    expect(readingLabel("storage.zfs.storage-pool.healthy", "storage")).toBe("Pool storage-pool health");
    expect(readingLabel("garage_freezer", "garage")).toBe("Garage freezer");
    expect(readingValue({ name: "storage.zfs.tank.healthy", last_value: 0, unit: "" })).toBe("degraded");
    expect(readingValue({ name: "x", last_value: 90.34, unit: "%" })).toBe("90.3%");
    expect(readingValue({ name: "x", last_value: 2, unit: "°F" })).toBe("2 °F");
  });

  it("says how each thing is doing and what its checks are", () => {
    expect(thingStatus(deskPc, M, S)).toEqual({ tone: "danger", label: "1 alert" });
    expect(thingStatus(pve2, M, S)).toEqual({ tone: "danger", label: "1 down" });
    expect(thingStatus(garage, M, S)).toEqual({ tone: "ok", label: "fine" });
    expect(thingStatus(core, M, S)).toEqual({ tone: "muted", label: "no readings yet" });
    expect(thingStatus(core, M, S, [{ label: "Nightly copy", ok: false, text: "none made yet" }])).toEqual({ tone: "danger", label: "backup needs a look" });
    expect(thingStatus(deskPc, M, S, [{ label: "Nightly copy", ok: false, text: "none made yet" }]).label).toBe("1 alert");
    expect(checksLine(deskPc, M)).toBe("2 checks, backup ok");
    expect(checksLine(pve2, M)).toBe("1 of 1 check down");
  });

  it("shows CPU, memory and the fullest disk on a machine's card", () => {
    expect(machineBars(deskPc, S).map((b) => [b.label, b.text, b.tone])).toEqual([
      ["CPU", "54%", "ok"],
      ["Memory", "33.8%", "ok"],
      ["Fullest: Disk P:", "90.3%", "danger"],
    ]);
  });

  it("says how much room a disk has when the hub knows its size", () => {
    const nas: Thing = { name: "nas", label: "nas", kind: "machine", monitors: [], sensors: ["nas.disk.share-cachedev1-data.used"], reachable: true, os: "linux" };
    const data = sensor("nas.disk.share-cachedev1-data.used", { last_value: 59, max: 90, size: { used: 2147843710976, free: 1472351158272, total: 3620748517376 } });
    expect(machineBars(nas, new Map([[data.name, data]])).map((b) => [b.label, b.text])).toEqual([["Data volume 1", "1.5 TB free of 3.6 TB"]]);
  });

  it("lists what needs a look: one row per incident, silent or out of bounds readings, the hub's backup", () => {
    const things = [core, deskPc, pve2, garage];
    const inc = ent("i1", "incident", { monitor_id: "x1", name: "pve2 Proxmox", opened_at: "2026-11-19T20:00:00Z", last_error: "no connection within 5 s" });
    const acked = ent("i2", "incident", { monitor_id: "o1", name: "Ollama", opened_at: "2026-11-19T19:00:00Z", acknowledged_at: "2026-11-19T19:30:00Z" });
    const stale = sensor("garage_freezer", { unit: "°F", state: "stale", last_at: "2026-11-19T15:00:00Z" });
    const looks = needsALook(things, monitors, [acked, inc], [...sensors.slice(0, 4), stale], [{ label: "Nightly copy", ok: false, text: "none in 30 h" }], now);
    expect(looks.map((l) => [l.thing, l.title, l.monitorId ?? l.sensor ?? null])).toEqual([
      ["pve2", "pve2 Proxmox down", "x1"],
      ["desk-pc", "Disk P: on desk-pc at 90.3%", "desk-pc.disk.p.used"],
      ["garage", "Garage freezer: no reading for 6 h", "garage_freezer"],
      ["core", "This hub's backup needs a look", null],
      ["desk-pc", "Ollama down", "o1"],
    ]);
    expect(looks[1].detail).toBe("alerts above 90%");
    // Down (a check, the hub's own backup) is major; a reading out of bounds or silent is minor.
    expect(looks.map((l) => l.severity)).toEqual(["major", "minor", "minor", "major", "major"]);
    expect(looks.map(lookTone)).toEqual(["danger", "warn", "warn", "danger", "muted"]);
    expect(techLight(looks, things, monitors, sensors)).toEqual({ tone: "danger", label: "4 things need a look", detail: "1 acknowledged; 3 machines, 4 checks, 5 readings" });
    expect(techLight([], things, monitors, sensors)).toEqual({ tone: "ok", label: "All good", detail: "3 machines, 4 checks, 5 readings" });
  });

  it("lights red while something down is not acknowledged, yellow while only readings need a look, grey once all are acknowledged, green when none do", () => {
    const things = [core, deskPc, pve2, garage];
    const up = monitors.filter((m) => m.id !== "x1");
    const inc = ent("i1", "incident", { monitor_id: "x1", name: "pve2 Proxmox", opened_at: "2026-11-19T20:00:00Z" });
    const acked = ent("i2", "incident", { monitor_id: "o1", name: "Ollama", opened_at: "2026-11-19T19:00:00Z", acknowledged_at: "2026-11-19T19:30:00Z" });
    const stale = sensor("garage_freezer", { unit: "°F", state: "stale", last_at: "2026-11-19T15:00:00Z" });
    const light = (incidents: typeof inc[], ss: SensorRow[], ms = up, backup: { label: string; ok: boolean; text: string }[] = []) =>
      techLight(needsALook(things, ms, incidents, ss, backup, now), things, ms, ss);
    // Readings only: yellow, worded as red is.
    expect(light([], sensors)).toEqual({ tone: "warn", label: "1 thing needs a look", detail: "3 machines, 3 checks, 5 readings" });
    expect(light([], [...sensors.slice(0, 4), stale])).toEqual({ tone: "warn", label: "2 things need a look", detail: "3 machines, 3 checks, 5 readings" });
    // Something down that was acknowledged leaves the reading yellow.
    expect(light([acked], sensors)).toEqual({ tone: "warn", label: "1 thing needs a look", detail: "1 acknowledged; 3 machines, 3 checks, 5 readings" });
    // Anything down not yet acknowledged is red: an incident, a check down without one, the hub's own backup.
    expect(light([inc], sensors).tone).toBe("danger");
    expect(light([], sensors, monitors)).toEqual({ tone: "danger", label: "2 things need a look", detail: "3 machines, 4 checks, 5 readings" });
    expect(light([], [], up, [{ label: "Nightly copy", ok: false, text: "none in 30 h" }])).toEqual({ tone: "danger", label: "1 thing needs a look", detail: "3 machines, 3 checks" });
    // Every look acknowledged: grey; none: green; nothing checked or read: grey.
    expect(light([acked], [])).toEqual({ tone: "muted", label: "1 acknowledged", detail: "3 machines, 3 checks" });
    expect(light([], [])).toEqual({ tone: "ok", label: "All good", detail: "3 machines, 3 checks" });
    expect(techLight([], [], [], [])).toEqual({ tone: "muted", label: "Nothing watched yet", detail: "" });
    expect(watchedLine([garage], [], [sensors[4]])).toBe("1 reading");
    expect(Object.entries(TONE_DOT)).toEqual([["ok", "up"], ["warn", "warn"], ["danger", "down"], ["muted", "unknown"]]);
  });
});

describe("a fix by the assistant", () => {
  it("says so, and says when it did not hold", () => {
    const ago = (iso: string) => (iso === "F" ? "5 min ago" : "2 h ago");
    expect(ackLine({ acknowledged_at: "F", fixed_at: "F", fix_note: "Restart nginx." }, ago)).toBe("Fixed by the assistant 5 min ago: Restart nginx. It closes when the check passes again.");
    expect(ackLine({ acknowledged_at: "F", fixed_at: "F", fix_note: "Restart nginx", closed_at: "C" }, ago)).toBe("Fixed by the assistant 5 min ago: Restart nginx.");
    expect(ackLine({ acknowledged_at: "A", ack_note: "planned" }, ago)).toBe("Acknowledged 2 h ago: planned");
    expect(ackLine({ fixed_at: "F", fix_failed_at: "X" }, ago)).toBe("");
    expect(fixFailedLine({ fixed_at: "F", fix_failed_at: "X" })).toBe("The assistant's fix did not hold");
    const inc = { id: "i1", kind: "incident", fields: { monitor_id: "m1", name: "web", opened_at: new Date().toISOString(), last_error: "status 502", fixed_at: new Date(Date.now() - 3600_000).toISOString(), fix_failed_at: new Date().toISOString() } } as unknown as Entity;
    const looks = needsALook([], [], [inc], []);
    expect(String(looks[0].detail)).toBe("The assistant's fix did not hold; status 502");
    expect(looks[0].acknowledged).toBe(false);
  });
});

describe("Today leaves the acknowledged out", () => {
  it("opens to what is not acknowledged, while the light still counts both", () => {
    const at = new Date().toISOString();
    const inc = (id: string, monitor: string, name: string, acked: boolean) =>
      ({ id, kind: "incident", fields: { monitor_id: monitor, name, opened_at: at, ...(acked ? { acknowledged_at: at } : {}) } }) as unknown as Entity;
    const looks = needsALook([], [], [inc("i1", "m1", "nas ping", true), inc("i2", "m2", "box ping", false)], []);
    expect(unacknowledged(looks).map((l) => l.title)).toEqual(["box ping down"]);
    expect(techLight(looks, [], [], []).label).toBe("1 thing needs a look");
    const quiet = needsALook([], [], [inc("i1", "m1", "nas ping", true)], []);
    expect(unacknowledged(quiet)).toEqual([]);
    expect(techLight(quiet, [], [], [])).toMatchObject({ tone: "muted", label: "1 acknowledged" });
  });
});

describe("Remove at the bottom of a machine's page", () => {
  it("says what goes and what stays", () => {
    const w = removeWords({ label: "nas", reachable: true }, 3, 12);
    expect(w.button).toBe("Remove nas");
    expect(w.question).toBe("Remove nas from Tech?");
    expect(w.detail).toBe("Its 3 checks and 12 readings are deleted. The hub stops reading it, and the assistant can no longer run commands there. Its history, fix notes and snippets stay, and show again if you add it back.");
    expect(removeWords({ label: "nas", reachable: false }, 3, 1).detail).toMatch(/^Its 3 checks and 1 reading are deleted\./);
    expect(removeWords({ label: "blog.example.com", reachable: false }, 1, 0).detail).toBe("Its check is deleted. Its history, fix notes and snippets stay, and show again if you add it back.");
    expect(removeWords({ label: "desk-pc", reachable: false, reports_itself: true }, 0, 4).detail).toMatch(/^Its 4 readings are deleted\. Its Aeneas app stops sending readings until you turn that on again there\./);
  });
  it("is not offered for the hub's own machine or a place", () => {
    expect(canRemove({ kind: "machine", hub: true })).toBe(false);
    expect(canRemove({ kind: "place" })).toBe(false);
    expect(canRemove({ kind: "machine" })).toBe(true);
    expect(canRemove({ kind: "service" })).toBe(true);
  });
});

describe("the hub's own sign in to a machine (1.0.44)", () => {
  const nas: Thing = { name: "nas", label: "nas", kind: "machine", monitors: [], sensors: [], reachable: true, os: "linux" };
  const trouble = "The hub can't sign in to nas: it turns the hub's key away. Add it again in Tech, Add machine, with its password. The hub then keeps the password sealed and fixes this by itself next time.";
  it("a machine the hub cannot sign in to is red, needs a look and turns Today's Tech line red", () => {
    const t = { ...nas, sign_in_trouble: trouble };
    expect(thingStatus(t, new Map(), new Map())).toEqual({ tone: "danger", label: "can't sign in" });
    const looks = needsALook([t], [], [], []);
    expect(looks).toEqual([{ key: "signin-nas", thing: "nas", title: "Can't sign in to nas", detail: trouble, severity: "major" }]);
    expect(techLight(looks, [t], [], []).tone).toBe("danger");
  });
  it("the machine's page says whether the hub keeps its password, and Remove says it is forgotten", () => {
    expect(signInLine({ ...nas, saved_sign_in: true })).toBe("The hub keeps the password you added nas with, sealed on the hub. If nas forgets the hub's key (some NAS boxes do after a restart), the hub signs in with it, puts the key back and tells you.");
    expect(signInLine(nas)).toBe("The hub keeps no password for nas. If nas forgets the hub's key, the hub tells you, and adding it again in Add machine fixes it.");
    expect(signInLine({ ...nas, hub: true })).toBeNull();
    expect(signInLine({ ...nas, reachable: false })).toBeNull();
    expect(signInLine({ ...nas, sign_in_trouble: trouble }), "the trouble line says it already").toBeNull();
    expect(signInLine({ ...nas, saved_sign_in: true, sign_in_trouble: "x" })).toMatch(/^The hub keeps the password/);
    expect(removeWords({ ...nas, saved_sign_in: true }, 0, 0).detail).toContain("The password the hub keeps for it is forgotten.");
    expect(removeWords(nas, 0, 0).detail).not.toContain("password");
    for (const l of [signInLine({ ...nas, saved_sign_in: true })!, signInLine(nas)!, trouble]) expect(l).not.toMatch(/[\u2013\u2014]| - /);
  });
});
