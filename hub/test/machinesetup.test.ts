import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ssh2 from "ssh2";
import { deviceKey, makeHub } from "./helpers.js";
import { IDENTITY_CHANGED, adoptComputer, hostKeyAlgorithms, hostKeysOf, hubPublicKey, knownHostsLine, parseInstall, posixInstall, setupMachineAccess, windowsInstall } from "../src/machinesetup.js";
import { removeThing, techThings, thingsWithSignIns } from "../src/tech.js";
import { forgetSignIn, keepSignIn, keptSignIn, repairSignIn, signInTrouble } from "../src/machinesignin.js";
import { readMachineInfo, readTroubleLine, takesKeysOnly } from "../src/machineinfo.js";
import type { NotifyEvent } from "../src/bus.js";
import { readMachines } from "../src/ai/hosts.js";

const { Server, utils } = ssh2;

test("the install steps and their answers", () => {
  const pub = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample aeneas-hub@server";
  assert.match(posixInstall(pub), /grep -qxF 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample aeneas-hub@server' "\$HOME\/\.ssh\/authorized_keys"/);
  const ps = Buffer.from(windowsInstall(pub).split(" ").at(-1)!, "base64").toString("utf16le");
  assert.match(ps, /administrators_authorized_keys/);
  assert.match(ps, /icacls \$f \/inheritance:r/);
  assert.deepEqual(parseInstall("ok=1\nkernel=Linux\nhost=NAS01\n"), { ok: true, os: "linux", host: "nas01" });
  assert.deepEqual(parseInstall("ok=1\r\nkernel=Windows\r\nhost=DESK-PC\r\n"), { ok: true, os: "windows", host: "desk-pc" });
  assert.deepEqual(parseInstall("kernel=Darwin\nhost=laptop"), { ok: false, os: "macos", host: "laptop" });
  const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from("ssh-ed25519"), Buffer.from([0, 0, 0, 1, 7])]);
  assert.equal(knownHostsLine("10.0.0.5", blob), `10.0.0.5 ssh-ed25519 ${blob.toString("base64")}`);
  assert.equal(knownHostsLine("10.0.0.5", blob, 2222), `[10.0.0.5]:2222 ssh-ed25519 ${blob.toString("base64")}`);
});

/** An SSH server that takes one password, then only the keys put in its authorized list, and acts as a Linux shell. */
function fakeMachine(dir: string, opts: { keysOnly?: boolean; keyboard?: boolean; password?: string; rsa?: boolean } = {}) {
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, "hostkey")]);
  // A second host key, as a NAS has: ssh may have kept this one.
  if (opts.rsa) execFileSync("ssh-keygen", ["-q", "-t", "rsa", "-b", "2048", "-m", "PEM", "-N", "", "-f", path.join(dir, "hostkey-rsa")]);
  const authorized: string[] = [];
  /** `password`: the one it takes (changed by a test); `attempts`: every password it was sent, right or wrong. */
  const seen = { password: 0, key: 0, attempts: 0, accepts: opts.password ?? "right" };
  const server = new Server({ hostKeys: [fs.readFileSync(path.join(dir, "hostkey")), ...(opts.rsa ? [fs.readFileSync(path.join(dir, "hostkey-rsa"))] : [])] }, (client) => {
    // A client that drops the connection (a host key it does not trust) is not the fake machine's failure.
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      const methods: ssh2.AuthenticationType[] = opts.keysOnly ? ["publickey"] : opts.keyboard ? ["publickey", "keyboard-interactive"] : ["password", "publickey"];
      if (ctx.method === "password") seen.attempts++;
      if (ctx.method === "password" && !opts.keysOnly && !opts.keyboard && ctx.username === "me" && ctx.password === seen.accepts) { seen.password++; return ctx.accept(); }
      if (ctx.method === "keyboard-interactive" && opts.keyboard && ctx.username === "me") {
        return ctx.prompt([{ prompt: "Password: ", echo: false }], (answers) => { if (answers[0] === "right") { seen.password++; ctx.accept(); } else ctx.reject(methods); });
      }
      if (ctx.method === "publickey" && ctx.username === "me") {
        const match = authorized.map((k) => utils.parseKey(k)).find((k) => !(k instanceof Error) && (k as ssh2.ParsedKey).getPublicSSH().equals(ctx.key.data)) as ssh2.ParsedKey | undefined;
        if (match && (!ctx.signature || match.verify(ctx.blob!, ctx.signature, ctx.hashAlgo))) { if (ctx.signature) seen.key++; return ctx.accept(); }
      }
      ctx.reject(methods);
    });
    client.on("ready", () => client.on("session", (accept) => {
      const session = accept();
      session.on("exec", (ok, _no, info) => {
        const stream = ok();
        const cmd = info.command;
        if (cmd === "echo %OS%") stream.write("%OS%\n");
        else if (cmd.includes("authorized_keys")) {
          const key = /grep -qxF '([^']+)'/.exec(cmd)?.[1];
          if (key && !authorized.includes(key)) authorized.push(key);
          stream.write("ok=1\nkernel=Linux\nhost=testbox\n");
        } else if (cmd === "echo ok") stream.write("ok\n");
        stream.exit(0);
        stream.end();
      });
    }));
  });
  return new Promise<{ port: number; authorized: string[]; seen: typeof seen; close: () => void }>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, authorized, seen, close: () => server.close() }));
  });
}

test("Add machine signs in once with the password, puts the hub's key there, checks it and adds the machine", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-setup-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  const m = await fakeMachine(dir);
  try {
    await assert.rejects(setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "wrong" }), /did not accept that user name and password/);
    assert.equal(m.authorized.length, 0);

    const out = await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "right" });
    assert.deepEqual(out, { machine: { name: "testbox", ssh: "me@127.0.0.1", os: "linux" }, created: true });
    assert.equal(m.authorized.length, 1, "the hub's key is on the machine");
    assert.match(m.authorized[0], /^ssh-ed25519 \S+ aeneas-hub@/, "a key the hub made for itself");
    assert.ok(m.seen.key >= 1, "and signing in with it worked before the machine was added");
    assert.match(fs.readFileSync(path.join(dir, "ssh", "known_hosts"), "utf8"), new RegExp(`^\\[127\\.0\\.0\\.1\\]:${m.port} ssh-ed25519 `, "m"), "the host key as seen at that sign-in");
    assert.deepEqual(readMachines(t.hub.cfg)?.find((x) => x.name === "testbox"), { name: "testbox", ssh: "me@127.0.0.1", os: "linux" });

    const again = await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "right", name: "Other Name" });
    assert.equal(again.created, false, "the same account again updates it, no second machine");
    assert.equal(m.authorized.length, 1, "and the key is not added twice");
    assert.ok(!JSON.stringify(readMachines(t.hub.cfg)).includes("right"), "the password is not in the machines list");
  } finally {
    m.close();
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

test("Add machine says plainly when sign-in is off on that machine, and checks what it is given", async () => {
  const t = makeHub();
  try {
    const free = await new Promise<number>((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
    await assert.rejects(setupMachineAccess(t.hub, { address: "127.0.0.1", port: free, user: "me", password: "x" }), /Remote Login.*OpenSSH Server.*openssh-server/s);
    await assert.rejects(setupMachineAccess(t.hub, { address: "nas; rm -rf /", user: "me", password: "x" }), /the address is a name or an IP address/);
    await assert.rejects(setupMachineAccess(t.hub, { address: "nas", user: "me$(id)", password: "x" }), /the user name/);
    const res = await t.api("/machines/setup", { method: "POST", json: { address: "nas", user: "me" } });
    assert.equal(res.status, 422);
  } finally { t.cleanup(); }
});

test("the assistant adds a machine only with a password manager item, and only after the owner approves", async () => {
  const { runTool } = await import("../src/ai/tools.js");
  const { ctxFor } = await import("./ai-helpers.js");
  const t = makeHub();
  try {
    const api = async (method: string, p: string, body?: unknown) => {
      const res = await t.api(p, { method, ...(body !== undefined ? { json: body } : {}) });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const calls: unknown[] = [];
    t.hub.ai.hosts.setupMachine = async (req) => { calls.push(req); return { machine: { name: "nas01", ssh: `${req.user}@${req.address}`, os: "linux" } }; };
    const result = async (args: Record<string, unknown>, session: string) => JSON.parse(((await runTool(api as never, { name: "add_machine", arguments: args }, ctxFor(t, session))) as { text: string }).text) as { error?: string; status?: string };
    const none = await result({ address: "10.0.0.20", user: "admin" }, "a1");
    assert.match(String(none.error), /password manager item/, "no password in chat: a password manager item or Add machine");
    const asked = await result({ address: "10.0.0.20", user: "admin", password_item: "Tech/NAS admin" }, "a2");
    assert.equal(asked.status, "waiting_for_approval");
    assert.equal(calls.length, 0, "nothing happens before the owner's yes");
    const pending = t.hub.ai.hosts.pendingFor("a2")!;
    assert.equal(pending.kind, "setup");
    assert.match(pending.command, /admin@10\.0\.0\.20.*\{\{secret:Tech\/NAS admin\}\}/);
    const out = await t.hub.ai.hosts.approve(pending.id);
    assert.deepEqual(calls, [{ address: "10.0.0.20", user: "admin", secret: "Tech/NAS admin" }]);
    assert.equal(out.result.exit_code, 0);
    assert.deepEqual([out.journal.fields.host, out.journal.fields.outcome], ["nas01", "done"], "its History says it was set up");
    t.hub.ai.hosts.setupMachine = async () => { throw new Error("10.0.0.21 did not accept that user name and password"); };
    await runTool(api as never, { name: "add_machine", arguments: { address: "10.0.0.21", user: "admin", password_item: "Tech/Other" } }, ctxFor(t, "a3"));
    await assert.rejects(t.hub.ai.hosts.approve(t.hub.ai.hosts.pendingFor("a3")!.id), /did not accept/);
  } finally { t.cleanup(); }
});

test("a computer whose app put the hub's key there is added only when it shows the host key the app read", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-adopt-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  const m = await fakeMachine(dir);
  try {
    m.authorized.push(await hubPublicKey());
    const own = fs.readFileSync(path.join(dir, "hostkey.pub"), "utf8").trim();
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, "otherkey")]);
    const other = fs.readFileSync(path.join(dir, "otherkey.pub"), "utf8").trim();
    assert.deepEqual(hostKeysOf([own, "not a key", own]), [own.split(" ").slice(0, 2).join(" ")], "keys are checked and kept once, without their comment");

    await assert.rejects(adoptComputer(t.hub, { name: "desk-pc", user: "me", os: "linux", host_keys: [other], addresses: ["127.0.0.1"], port: m.port }), /could not sign in to desk-pc at 127\.0\.0\.1/, "another computer's host key: not this one");
    assert.equal(readMachines(t.hub.cfg)?.length ?? 0, 0);

    fs.mkdirSync(path.join(dir, "ssh"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ssh", "known_hosts"), `[127.0.0.1]:${m.port} ${other}\nelsewhere ${other}\n`);
    const out = await adoptComputer(t.hub, { name: "Desk-PC", user: "me", os: "linux", host_keys: [own], addresses: ["nothing-here.invalid", "127.0.0.1"], port: m.port });
    assert.deepEqual(out, { machine: { name: "desk-pc", ssh: "me@127.0.0.1", os: "linux" }, created: true });
    const known = fs.readFileSync(path.join(dir, "ssh", "known_hosts"), "utf8");
    assert.ok(known.includes(`[127.0.0.1]:${m.port} ${own.split(" ").slice(0, 2).join(" ")}`), "the key the computer gave is kept for that address");
    assert.ok(!known.includes(`[127.0.0.1]:${m.port} ${other}`), "and the stale one for that address goes");
    assert.ok(known.includes(`elsewhere ${other}`), "other machines' lines stay");
    await assert.rejects(adoptComputer(t.hub, { name: "desk-pc", user: "me", os: "linux", host_keys: [own], addresses: ["10.9.9.9"], port: m.port }), /already one of the hub's machines/);
    await assert.rejects(adoptComputer(t.hub, { name: "x", user: "me", os: "linux", host_keys: [], addresses: ["127.0.0.1"] }), /host keys are needed/);
  } finally {
    m.close();
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

test("a computer's app reports it: readings and OS under its name, never over the hub's own or another device's", async () => {
  const t = makeHub();
  try {
    t.hub.modules.set({ homelab: true, sensors: true });
    const key = await deviceKey(t, "Desk PC", "windows");
    const put = (k: string, body: unknown) => t.app.request("/devices/me/computer", { method: "PUT", headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const output = "cpu 12.5\r\nos Windows 11 Pro\r\nmem 41.2\r\ndisk C 63.1\r\ndisk D 91.4\r\ngpu 0, 55, 2048, 8192\r\n";
    const res = await put(key, { name: "DESK-PC", output });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { name: "desk-pc", read_by_hub: false, kept: 6 });
    const thing = techThings(t.hub).find((x) => x.name === "desk-pc")!;
    assert.equal(thing.kind, "machine");
    assert.equal(thing.reports_itself, true);
    assert.equal(thing.os_name, "Windows 11 Pro");
    assert.deepEqual(thing.sensors.sort(), ["desk-pc.cpu.used", "desk-pc.disk.c.used", "desk-pc.disk.d.used", "desk-pc.gpu0.temp", "desk-pc.gpu0.vram", "desk-pc.memory.used"]);
    const d = t.hub.store.list({ kind: "sensor", limit: 100 }).find((s) => s.fields.name === "desk-pc.disk.d.used")!;
    assert.equal(d.fields.state, "high", "a full disk alerts as on any machine");

    const other = await deviceKey(t, "Laptop", "windows");
    assert.equal((await put(other, { name: "desk-pc", output })).status, 409, "another device does not report under that name");
    assert.equal((await t.api("/devices/me/computer", { method: "PUT", json: { name: "desk-pc", output } })).status, 400, "only a device's own key");
    assert.equal((await put(key, { name: "bad name!", output })).status, 422);

    fs.writeFileSync(path.join(t.hub.cfg.dataDir, "hosts.json"), JSON.stringify([{ name: "nas01", ssh: "admin@10.0.0.5", os: "linux" }]));
    t.hub.ai.hosts.forget();
    assert.deepEqual(await (await put(other, { name: "nas01", output })).json(), { name: "nas01", read_by_hub: true, kept: 0 }, "the hub's own readings win");
    assert.equal(t.hub.store.list({ kind: "sensor", limit: 100 }).filter((s) => String(s.fields.name).startsWith("nas01.")).length, 0);
  } finally { t.cleanup(); }
});

test("Add machine tells a machine that takes only keys from a wrong password, and types the password into a prompt", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-keys-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  try {
    fs.mkdirSync(path.join(dir, "a"));
    fs.mkdirSync(path.join(dir, "b"));
    const k = await fakeMachine(path.join(dir, "a"), { keysOnly: true });
    await assert.rejects(setupMachineAccess(t.hub, { address: "127.0.0.1", port: k.port, user: "me", password: "right" }), /takes no passwords for SSH sign-in, only keys/);
    k.close();
    const kb = await fakeMachine(path.join(dir, "b"), { keyboard: true });
    await assert.rejects(setupMachineAccess(t.hub, { address: "127.0.0.1", port: kb.port, user: "me", password: "wrong" }), /did not accept that user name and password/);
    const out = await setupMachineAccess(t.hub, { address: "127.0.0.1", port: kb.port, user: "me", password: "right" });
    assert.equal(out.machine.name, "testbox");
    assert.equal(kb.seen.password, 1, "the password went into the machine's prompt");
    kb.close();
  } finally {
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

/** What ssh says when a machine turns the hub's key away (a QNAP after a restart). */
const REFUSED = "me@127.0.0.1: Permission denied (publickey,password,keyboard-interactive).";

test("Add machine keeps the password sealed, and the hub signs in with it by itself when the machine forgets its key", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-signin-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  const m = await fakeMachine(dir);
  const told: NotifyEvent[] = [];
  t.hub.bus.on("notify", (e: NotifyEvent) => told.push(e));
  const host = { name: "testbox", target: "me@127.0.0.1", local: false };
  const at = (iso: string) => new Date(iso);
  try {
    await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "right", item: "Tech/Test box" });
    assert.deepEqual({ ...keptSignIn(t.hub, "testbox"), saved_at: "" }, { ssh: "me@127.0.0.1", password: "right", item: "Tech/Test box", saved_at: "" });
    const sealed = fs.readFileSync(path.join(t.hub.cfg.dataDir, "connections.json"), "utf8");
    assert.ok(sealed.startsWith("sb1:") && !sealed.includes("right"), "sealed on disk with the hub's other sign-ins");
    assert.equal(thingsWithSignIns(t.hub).find((x) => x.name === "testbox")?.saved_sign_in, true, "the machine's page says the hub keeps it");

    // The machine restarts and forgets the hub's key.
    m.authorized.length = 0;
    const attempts = m.seen.attempts;
    const readItem = async () => { throw new Error("signed out"); };
    assert.equal(await repairSignIn(t.hub, host, REFUSED, at("2026-12-20T10:00:00Z"), { port: m.port, readItem }), "repaired", "the kept copy serves while the password manager is signed out");
    assert.equal(m.authorized.length, 1, "the key is back");
    assert.equal(m.seen.attempts, attempts + 1, "one sign in with the password");
    const history = t.hub.store.list({ kind: "journal" }).filter((j) => j.fields.host === "testbox");
    assert.match(String(history.at(-1)?.fields.what), /^testbox turned the hub's key away, as some NAS boxes do after a restart\. The hub signed in with the password it keeps for testbox and put its key back\.$/);
    assert.deepEqual(told.map((e) => [e.kind, e.state, e.name]), [["machine", "repaired", "testbox"]], "one alert says what it did");
    assert.equal(readMachineInfo(t.hub).testbox.sign_in_repaired_at, "2026-12-20T10:00:00.000Z");

    // At most once an hour, whatever the machine does.
    m.authorized.length = 0;
    assert.equal(await repairSignIn(t.hub, host, REFUSED, at("2026-12-20T10:30:00Z"), { port: m.port }), "waiting");
    assert.equal(m.seen.attempts, attempts + 1, "no password sent inside the hour");

    // Its password was changed: turned away once, then never tried again until a password is saved.
    m.seen.accepts = "changed";
    assert.equal(await repairSignIn(t.hub, host, REFUSED, at("2026-12-20T11:01:00Z"), { port: m.port }), "refused");
    assert.equal(m.seen.attempts, attempts + 2);
    assert.equal(await repairSignIn(t.hub, host, REFUSED, at("2026-12-20T14:00:00Z"), { port: m.port }), "refused");
    assert.equal(m.seen.attempts, attempts + 2, "a machine that locks out an address after failed sign ins is not pushed there");
    assert.equal(told.length, 2, "the trouble is told once");
    assert.equal(told[1].title, "The hub can't sign in to testbox: it turns away the hub's key and the password the hub keeps for it. Add it again in Tech, Add machine, with its new password.");
    const thing = thingsWithSignIns(t.hub).find((x) => x.name === "testbox")!;
    assert.equal(thing.sign_in_trouble, told[1].title, "Tech says the same until a reading comes");

    // Added again with the new password: kept, and the hub tries again next time.
    await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "changed" });
    assert.equal(keptSignIn(t.hub, "testbox")?.password, "changed");
    assert.equal(keptSignIn(t.hub, "testbox")?.item, undefined, "a typed password has no item");
    assert.equal(readMachineInfo(t.hub).testbox.sign_in_refused_at, null);

    // Forget password, then Remove (which forgets too).
    assert.equal((await t.api("/tech/things/testbox/forget-password", { method: "POST", json: {} })).status, 200);
    assert.equal(keptSignIn(t.hub, "testbox"), null);
    assert.equal(thingsWithSignIns(t.hub).find((x) => x.name === "testbox")?.saved_sign_in, undefined);
    assert.equal(await repairSignIn(t.hub, host, REFUSED, at("2026-12-21T10:00:00Z"), { port: m.port }), "no_password");
    assert.equal(told.at(-1)!.title, "The hub can't sign in to testbox: it turns the hub's key away. Add it again in Tech, Add machine, with its password. The hub then keeps the password sealed and fixes this by itself next time.");
    await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "changed" });
    removeThing(t.hub, "testbox");
    assert.equal(keptSignIn(t.hub, "testbox"), null, "Remove forgets the password");
    assert.equal(forgetSignIn(t.hub, "testbox"), false);
  } finally {
    m.close();
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

test("the hub sends its kept password only to the machine it added, never to one with another identity", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-signin-id-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  const m = await fakeMachine(dir);
  const told: NotifyEvent[] = [];
  t.hub.bus.on("notify", (e: NotifyEvent) => told.push(e));
  const host = { name: "testbox", target: "me@127.0.0.1", local: false };
  try {
    await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "right" });
    // Another machine answers at that address now: known_hosts holds the first one's key.
    const other = path.join(dir, "other");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", other]);
    fs.writeFileSync(path.join(dir, "ssh", "known_hosts"), `[127.0.0.1]:${m.port} ${fs.readFileSync(`${other}.pub`, "utf8").split(" ").slice(0, 2).join(" ")}\n`);
    m.authorized.length = 0;
    const attempts = m.seen.attempts;
    assert.equal(await repairSignIn(t.hub, host, REFUSED, new Date("2026-12-20T10:00:00Z"), { port: m.port }), "failed");
    assert.equal(m.seen.attempts, attempts, "the password never left the hub");
    assert.equal(m.authorized.length, 0);
    assert.equal(readMachineInfo(t.hub).testbox.sign_in_failed, IDENTITY_CHANGED);
    assert.match(told[0].title, /no longer shows the identity \(SSH host key\) it had when it was added, so the hub did not send it the password\. If you reinstalled it, add it again in Tech, Add machine\.$/);
    // ssh itself saying the identity changed is never answered with the password either.
    assert.equal(await repairSignIn(t.hub, host, "Host key verification failed.", new Date("2026-12-20T12:00:00Z"), { port: m.port }), "failed");
    assert.equal(m.seen.attempts, attempts);
    // No dashes in what people read.
    for (const info of [{ read_error: REFUSED }, { read_error: REFUSED, sign_in_failed: "timed out" }, { read_error: "Host key verification failed." }]) {
      for (const kept of [true, false]) assert.doesNotMatch(signInTrouble("box", info, kept), /[\u2013\u2014]| - /);
    }
    assert.equal(signInTrouble("box", { read_error: "ssh: connect to host box port 22: Operation timed out" }, true), "", "a machine that is off is not a sign in trouble");
  } finally {
    m.close();
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

test("the hub's own sign in asks for the kind of host key ssh kept, so a NAS with several is still the same machine", { skip: process.platform === "win32" }, async () => {
  const t = makeHub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-signin-rsa-"));
  const before = process.env.EA_SSH_DIR;
  process.env.EA_SSH_DIR = path.join(dir, "ssh");
  const m = await fakeMachine(dir, { rsa: true });
  try {
    await setupMachineAccess(t.hub, { address: "127.0.0.1", port: m.port, user: "me", password: "right" });
    // ssh itself kept the RSA key (an older machine, or ssh's own order), not the one ssh2 saw first.
    fs.writeFileSync(path.join(dir, "ssh", "known_hosts"), `[127.0.0.1]:${m.port} ${fs.readFileSync(path.join(dir, "hostkey-rsa.pub"), "utf8").split(" ").slice(0, 2).join(" ")}\n`);
    m.authorized.length = 0;
    assert.equal(await repairSignIn(t.hub, { name: "testbox", target: "me@127.0.0.1", local: false }, REFUSED, new Date("2026-12-20T10:00:00Z"), { port: m.port }), "repaired");
    assert.equal(m.authorized.length, 1);
    assert.deepEqual(hostKeyAlgorithms(["ssh-rsa AAAA", "ssh-ed25519 AAAA", "ecdsa-sha2-nistp256 AAAA", "ssh-dss AAAA"]), ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa", "ssh-ed25519", "ecdsa-sha2-nistp256"]);
  } finally {
    m.close();
    if (before === undefined) delete process.env.EA_SSH_DIR; else process.env.EA_SSH_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  }
});

test("saving the machines list forgets the password of a machine that left it or got another address", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "nas", ssh: "jamie@10.0.0.6" }, { name: "box", ssh: "jamie@10.0.0.7" }, { name: "pi", ssh: "jamie@10.0.0.8" }]));
    t.hub.cfg.hostsFile = path.join(t.dir, "hosts.json");
    keepSignIn(t.hub, "nas", "jamie@10.0.0.6", "one");
    keepSignIn(t.hub, "box", "jamie@10.0.0.7", "two");
    keepSignIn(t.hub, "pi", "jamie@10.0.0.8", "three");
    const res = await t.api("/machines", { method: "PUT", json: { machines: [{ name: "nas", ssh: "jamie@10.0.0.6" }, { name: "pi", ssh: "jamie@10.0.0.99" }] } });
    assert.equal(res.status, 200);
    assert.equal(keptSignIn(t.hub, "nas")?.password, "one", "unchanged, kept");
    assert.equal(keptSignIn(t.hub, "box"), null, "left the list");
    assert.equal(keptSignIn(t.hub, "pi"), null, "another address: never sent there");
  } finally { t.cleanup(); }
});

test("a machine that takes keys only gets the fix that works there, and the hub sends it no password", async () => {
  const t = makeHub();
  const told: NotifyEvent[] = [];
  t.hub.bus.on("notify", (e: NotifyEvent) => told.push(e));
  const KEYS_ONLY = "me@laptop.local: Permission denied (publickey).";
  try {
    assert.equal(takesKeysOnly(KEYS_ONLY), true);
    assert.equal(takesKeysOnly(REFUSED), false, "a machine that offers passwords too");
    assert.equal(takesKeysOnly("me@nas: Permission denied (publickey,keyboard-interactive)."), false);
    assert.equal(takesKeysOnly("ssh: connect to host laptop port 22: Connection timed out"), false);

    // Kept from before the machine was set to keys only: still never sent.
    keepSignIn(t.hub, "laptop", "me@laptop.local", "made-up-password");
    let setupCalled = false;
    const host = { name: "laptop", target: "me@laptop.local", local: false };
    const setup = async () => { setupCalled = true; throw new Error("not called"); };
    assert.equal(await repairSignIn(t.hub, host, KEYS_ONLY, new Date("2026-12-24T10:00:00Z"), { setup }), "keys_only");
    assert.equal(setupCalled, false, "no password goes to a machine that takes keys only");
    assert.equal(told.length, 1);
    assert.equal(told[0].title, "The hub can't sign in to laptop: it turns the hub's key away and takes no passwords, so the hub can't put its key back by itself. Put the hub's key back in that account's authorized keys by hand: Add machine shows it under The hub can already sign in to it.");
    // Told once per spell.
    assert.equal(await repairSignIn(t.hub, host, KEYS_ONLY, new Date("2026-12-24T10:10:00Z"), { setup }), "keys_only");
    assert.equal(told.length, 1);

    // A Windows computer: the Aeneas app's own button puts the key back with no password.
    const info = { ...readMachineInfo(t.hub).laptop, os: "windows" };
    assert.equal(signInTrouble("laptop", info, true), "The hub can't sign in to laptop: it turns the hub's key away and takes no passwords, so the hub can't put its key back by itself. On laptop, open Aeneas, Settings, This computer, and press Let the hub sign in to this computer. Without Aeneas there, put the hub's key back in that account's authorized keys by hand: Add machine shows it under The hub can already sign in to it.");
    const line = readTroubleLine(info, "laptop");
    assert.match(line, /takes keys only, so no password helps and add_machine cannot fix it/);
    assert.match(line, /Let the hub sign in to this computer/);
    assert.doesNotMatch(line, /This is the fix: add_machine/);
  } finally { t.cleanup(); }
});
