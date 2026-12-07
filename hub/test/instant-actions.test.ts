import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { INSTANT_TEXTS, instantResultLine, type InstantHost, type InstantRun } from "@everythingapp/shared";
import { deviceKey, makeHub, TOKEN, type TestHub } from "./helpers.js";
import { INSTANT_BASH_READER, INSTANT_MARK, INSTANT_PYTHON_READER, INSTANT_SUDO_PAD, instantDigest, instantWrapper } from "../src/instant-actions.js";
import { quoteSecret, SECRET_REF, shellQuote } from "../src/secrets.js";
import { refuseToolCall } from "../src/ai/api-guard.js";
import { loadConfig } from "../src/config.js";
import { createHub } from "../src/hub.js";
import type { Host, RunResult } from "../src/ai/hosts.js";

// Instant actions on the hub (CONTRACT.md, Tech: instant actions): the owner's slide approves an action's exact
// command, machine, shell and time limit, the hub alone keeps that, and a run goes ahead only while it still matches.
// Made-up machines (nas, server, desk-pc); a fake runner, so nothing runs anywhere.

const MACHINES = [
  { name: "nas", ssh: "admin@nas.lan" },
  { name: "server", local: true },
  { name: "desk-pc", ssh: "robin@desk-pc.lan", os: "windows" },
];

type Call = { host: string; command: string; timeoutS: number; input?: string };

function setup(opts: { result?: (call: Call) => RunResult | Promise<RunResult>; hub?: Record<string, unknown> } = {}): TestHub & { calls: Call[] } {
  const t = makeHub(opts.hub);
  fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify(MACHINES));
  t.hub.cfg.hostsFile = path.join(t.dir, "hosts.json");
  t.hub.ai.hosts.forget();
  const calls: Call[] = [];
  t.hub.ai.hosts.runner = async (host: Host, command: string, timeoutS: number, meta) => {
    const call: Call = { host: host.name, command, timeoutS, ...(meta?.input !== undefined ? { input: meta.input } : {}) };
    calls.push(call);
    return opts.result ? opts.result(call) : { exit_code: 0, output: "ok", timed_out: false, ms: 2100 };
  };
  return Object.assign(t, { calls });
}

const fields = (over: Record<string, unknown> = {}) => ({ title: "Restart nginx", host: "nas", shell: "default", command: "sudo systemctl restart nginx", timeout_s: 120, icon: "restart", color: "warn", ...over });

async function json<T = any>(r: Response): Promise<T> { return (await r.json()) as T; }

async function approve(t: TestHub, id: string, over: Record<string, unknown> = {}, create = true, headers: Record<string, string> = {}): Promise<Response> {
  return t.api(`/instant-actions/${id}/approve`, { method: "POST", json: { fields: fields(over), ...(create ? { create: true } : {}) }, headers });
}

const run = (t: TestHub, id: string, body: Record<string, unknown> = {}) => t.api(`/instant-actions/${id}/run`, { method: "POST", json: body });
const entity = (t: TestHub, id: string) => t.hub.store.get(id)!;

test("instant actions: the digest is the contract's, of the machine as Machines resolves it", () => {
  const host: Host = { name: "nas", aliases: ["nas"], target: "admin@nas.lan", os: "linux", local: false, via: "ssh admin@nas.lan" };
  const want = crypto.createHash("sha256").update(JSON.stringify(["aeneas-instant-action/1", "id-1", "nas", "admin@nas.lan", "linux", false, "bash", "uptime", 60])).digest("hex");
  assert.equal(instantDigest("id-1", host, "bash", "uptime", 60), want);
  // Any part of the machine's identity is part of it.
  assert.notEqual(instantDigest("id-1", { ...host, target: "admin@10.0.0.9" }, "bash", "uptime", 60), want);
  assert.notEqual(instantDigest("id-1", { ...host, os: "macos" }, "bash", "uptime", 60), want);
  assert.notEqual(instantDigest("id-1", { ...host, local: true }, "bash", "uptime", 60), want);
  assert.notEqual(instantDigest("id-2", host, "bash", "uptime", 60), want);
  // Running as root adds "root" and the sudo password item at the end; an action that does not keeps its digest.
  const root = crypto.createHash("sha256").update(JSON.stringify(["aeneas-instant-action/1", "id-1", "nas", "admin@nas.lan", "linux", false, "bash", "uptime", 60, "root", "Storage sudo"])).digest("hex");
  assert.equal(instantDigest("id-1", host, "bash", "uptime", 60, { sudoItem: "Storage sudo" }), root);
  assert.notEqual(instantDigest("id-1", host, "bash", "uptime", 60, { sudoItem: "" }), root);
  assert.equal(instantDigest("id-1", host, "bash", "uptime", 60, undefined), want);
});

test("instant actions: the machines an action may run on, with the shells each offers; a helped person's computer is not one", async () => {
  const t = setup();
  try {
    t.hub.ai.hosts.extraHosts = () => [{ name: "jamies-laptop", aliases: ["jamies-laptop"], target: "jamies-laptop", os: "windows", local: false, via: "through Jamie's hub", helper: { account: "jamie", device: "d1" } }];
    const hosts = (await json<{ hosts: InstantHost[] }>(await t.api("/instant-actions/hosts"))).hosts;
    const by = new Map(hosts.map((h) => [h.name, h]));
    assert.deepEqual(by.get("nas"), { name: "nas", os: "linux", local: false, via: "ssh admin@nas.lan", shells: ["default", "bash", "python"] });
    assert.deepEqual(by.get("desk-pc")?.shells, ["default", "python"]);
    assert.equal(by.get("server")?.local, true);
    assert.ok(!by.has("jamies-laptop"), "a helped computer is never offered");
    const r = await approve(t, crypto.randomUUID(), { host: "jamies-laptop", shell: "default", command: "Get-Date" });
    assert.equal(r.status, 422);
    assert.match((await json(r)).error, /computer you help with/);
  } finally { t.cleanup(); }
});

test("instant actions: the owner's slide saves exactly the fields shown and approves them; the display copies follow", async () => {
  const t = setup();
  try {
    const key = await deviceKey(t, "Kitchen iPad", "ipad");
    const id = crypto.randomUUID();
    const r = await t.app.request(`/instant-actions/${id}/approve`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ fields: fields({ rollback: "sudo systemctl start nginx" }), create: true }) });
    assert.equal(r.status, 200);
    const { action } = await json<{ action: { id: string; kind: string; fields: Record<string, unknown> } }>(r);
    assert.equal(action.kind, "instant_action");
    assert.deepEqual(
      [action.fields.title, action.fields.host, action.fields.shell, action.fields.command, action.fields.timeout_s, action.fields.rollback, action.fields.icon, action.fields.color, action.fields.source],
      ["Restart nginx", "nas", "default", "sudo systemctl restart nginx", 120, "sudo systemctl start nginx", "restart", "warn", "owner"],
    );
    assert.ok(typeof action.fields.approved_at === "string");
    assert.equal(action.fields.approved_on, "Kitchen iPad");
    assert.equal(action.fields.risk, "medium");
    assert.equal(action.fields.reads_only, false);
    const row = t.hub.db.prepare("SELECT * FROM instant_approvals WHERE action_id = ?").get(id) as { digest: string; device_id: string };
    const nas = t.hub.ai.hosts.host("nas")!;
    assert.equal(row.digest, instantDigest(id, nas, "default", "sudo systemctl restart nginx", 120));
    assert.ok(row.device_id);
    // Saved again with no rollback shown: none is kept.
    const again = await json<{ action: { fields: Record<string, unknown> } }>(await approve(t, id, {}, false));
    assert.equal(again.action.fields.rollback, undefined);
    assert.ok(again.action.fields.approved_at);
    // The same fields again (a write that changes nothing) still shows it approved.
    const same = await json<{ action: { fields: Record<string, unknown> } }>(await approve(t, id, {}, false));
    assert.ok(same.action.fields.approved_at);
    // A destructive command is high risk; one that only reads is low and reads_only.
    const rm = crypto.randomUUID();
    assert.equal((await json(await approve(t, rm, { command: "rm -rf /srv/cache/tmp" }))).action.fields.risk, "high");
    const df = crypto.randomUUID();
    const reads = (await json(await approve(t, df, { command: "df -h", shell: "bash" }))).action.fields;
    assert.deepEqual([reads.risk, reads.reads_only], ["low", true]);
    // Python never counts as only reading, nor does a command that names a secret.
    assert.equal((await json(await approve(t, crypto.randomUUID(), { command: "print(1)", shell: "python" }))).action.fields.reads_only, false);
    assert.equal((await json(await approve(t, crypto.randomUUID(), { command: "cat /tmp/{{secret:Router}}" }))).action.fields.reads_only, false);
  } finally { t.cleanup(); }
});

test("instant actions: approve refuses what breaks a rule, with the words every client shows", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    const expect = async (over: Record<string, unknown>, status: number, words: RegExp, create = true, aid: string = id) => {
      const r = await approve(t, aid, over, create);
      assert.equal(r.status, status, JSON.stringify(over));
      assert.match((await json(r)).error, words, JSON.stringify(over));
    };
    await expect({}, 404, /no instant action with that id/, false);
    await expect({ command: `curl -H "Authorization: Bearer abc${"d".repeat(10)}1234567890XYZ" http://router.lan` }, 422, /looks like a bearer token\. Keep it in your password manager and write \{\{secret:Name\}\}/);
    await expect({ command: "echo \u0007done" }, 422, /control character \(U\+0007\)/);
    await expect({ command: "rm -rf /tmp/cache ‮#/ fr- mr" }, 422, /does not show \(U\+202E\)/);
    await expect({ title: "" }, 422, /title is empty/);
    await expect({ timeout_s: 4 }, 422, /time limit is whole seconds from 5 to 3600/);
    await expect({ host: "laptop" }, 422, /laptop is not a machine in Machines/);
    await expect({ host: "desk-pc", shell: "bash" }, 422, /Bash does not run on desk-pc\. Choose PowerShell or Python\./);
    await expect({}, 422, /id is a UUID/, true, "not-a-uuid");
    const task = t.hub.store.create("task", { title: "Buy filters", status: "next", order: 1 });
    await expect({}, 409, /not an instant action/, true, task.id);
    // A deleted action is not saved again.
    assert.equal((await approve(t, id)).status, 200);
    await t.api(`/entities/${id}`, { method: "DELETE" });
    await expect({}, 404, /was deleted/, false);
  } finally { t.cleanup(); }
});

test("instant actions: any write of the command, machine name, shell or time limit takes the approval away; the rest keeps it", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    await approve(t, id);
    // The title, rollback, icon and color are not approved: the approval stands.
    await t.api(`/entities/${id}`, { method: "PATCH", json: { fields: { title: "Nginx", rollback: "start it", icon: "bolt", color: "danger" } } });
    assert.ok(entity(t, id).fields.approved_at);
    // Naming the command it already has keeps it too: digests are compared, not the fields a patch named.
    await t.api(`/entities/${id}`, { method: "PATCH", json: { fields: { command: "sudo systemctl restart nginx", timeout_s: 120 } } });
    assert.ok(entity(t, id).fields.approved_at);
    assert.equal((await run(t, id)).status, 200);
    for (const [k, v] of [["command", "sudo systemctl stop nginx"], ["host", "server"], ["shell", "bash"], ["timeout_s", 60]] as const) {
      await approve(t, id, {}, false);
      assert.ok(entity(t, id).fields.approved_at);
      // Through sync, as a device writes it.
      const push = await t.api("/sync/push", { method: "POST", json: { device_id: "dev-1", patches: [{ id, kind: "instant_action", ts: new Date(Date.now() + 1000).toISOString(), fields: { [k]: v } }] } });
      assert.equal(push.status, 200);
      assert.equal(entity(t, id).fields.approved_at, undefined, k);
      assert.equal(t.hub.db.prepare("SELECT 1 FROM instant_approvals WHERE action_id = ?").get(id), undefined, k);
      const r = await run(t, id);
      assert.equal(r.status, 409, k);
      const body = await json(r);
      assert.deepEqual([body.needs_approval, body.reason, body.error], [true, "changed", INSTANT_TEXTS.needsApproval.changed], k);
    }
  } finally { t.cleanup(); }
});

test("instant actions: the hub's display copies are put back whatever a device or the assistant writes, without a loop", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    // Saved as a draft through sync, with forged display copies: none of them stands.
    const ts = new Date().toISOString();
    await t.api("/sync/push", { method: "POST", json: { device_id: "dev-1", patches: [{ id, kind: "instant_action", ts, create: true, fields: { title: "Wipe", host: "nas", command: "rm -rf /srv/data", approved_at: ts, approved_on: "Forged", risk: "low", reads_only: true, last_run: { id: "x", at: ts, state: "done", exit_code: 0 } } }] } });
    const e = entity(t, id);
    assert.deepEqual([e.fields.approved_at, e.fields.approved_on, e.fields.risk, e.fields.reads_only, e.fields.last_run], [undefined, undefined, "high", false, undefined]);
    const r = await run(t, id);
    assert.equal(r.status, 409);
    assert.equal((await json(r)).reason, "never");
    assert.equal(t.calls.length, 0, "nothing ran");
    // An approved one: a forged approved_on or last_run is put back too, and the heal settles.
    await approve(t, id, { command: "uptime", shell: "bash" }, false);
    const before = t.hub.store.seq();
    await t.api(`/entities/${id}`, { method: "PATCH", json: { fields: { approved_on: "Somewhere else", last_run: { id: "y", at: ts, state: "failed", exit_code: 3 }, risk: "high" } } });
    const healed = entity(t, id);
    assert.equal(healed.fields.approved_on, undefined, "the main key's slide names no device");
    assert.equal(healed.fields.last_run, undefined);
    assert.equal(healed.fields.risk, "low");
    assert.ok(t.hub.store.seq() - before <= 2, "one write and one heal, no more");
  } finally { t.cleanup(); }
});

test("instant actions: a run starts only while the approval matches; the result, journal entry and last run follow", async () => {
  const t = setup({ result: () => ({ exit_code: 0, output: `restarted ${TOKEN}`, timed_out: false, ms: 2100 }) });
  try {
    const id = crypto.randomUUID();
    const r0 = await run(t, id);
    assert.equal(r0.status, 404);
    await approve(t, id, { rollback: "sudo systemctl start nginx" });
    const r = await run(t, id);
    assert.equal(r.status, 200);
    const { run: done } = await json<{ run: InstantRun }>(r);
    assert.deepEqual([done.action_id, done.host, done.state, done.exit_code, done.timed_out, done.ms], [id, "nas", "done", 0, false, 2100]);
    assert.equal(done.output, undefined, "the answer to a press carries no output");
    assert.ok(done.ended_at && done.started_at && done.journal_id);
    assert.equal(instantResultLine(done, 120), "Done in 2.1 s.");
    assert.deepEqual(t.calls, [{ host: "nas", command: "sudo systemctl restart nginx", timeoutS: 120 }]);
    // Its output, cleaned of the hub's own key.
    const one = (await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${done.id}`))).run;
    assert.equal(one.output, "restarted [secret]");
    // The journal entry, written before it ran.
    const j = entity(t, done.journal_id);
    assert.deepEqual([j.fields.what, j.fields.host, j.fields.command, j.fields.risk, j.fields.rollback, j.fields.outcome, j.fields.session_id], ["Instant action: Restart nginx", "nas", "sudo systemctl restart nginx", "medium", "sudo systemctl start nginx", "done", `instant-${id}`]);
    // The action's last run, never with output.
    assert.deepEqual(entity(t, id).fields.last_run, { id: done.id, at: done.started_at, state: "done", exit_code: 0, ms: 2100 });
    // Runs, newest first, without output; at most 50.
    await run(t, id);
    const runs = (await json<{ runs: InstantRun[] }>(await t.api(`/instant-actions/${id}/runs?limit=1`))).runs;
    assert.equal(runs.length, 1);
    assert.notEqual(runs[0].id, done.id);
    assert.equal(runs[0].output, undefined);
    assert.equal((await json<{ runs: InstantRun[] }>(await t.api(`/instant-actions/${id}/runs?limit=500`))).runs.length, 2);
    // Another action's run is not this one's.
    const other = crypto.randomUUID();
    await approve(t, other);
    assert.equal((await t.api(`/instant-actions/${other}/runs/${done.id}`)).status, 404);
    // Output goes with retention (and is never in the entity).
    t.hub.chatDb.prepare("UPDATE ai_actions SET output = NULL WHERE id = ?").run(done.id);
    assert.equal((await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${done.id}`))).run.output, undefined);
  } finally { t.cleanup(); }
});

test("instant actions: what only reads is journaled as a lookup; a destructive command at high risk", async () => {
  const t = setup();
  try {
    const df = crypto.randomUUID();
    await approve(t, df, { title: "Disk space", command: "df -h", shell: "bash" });
    const a = (await json<{ run: InstantRun }>(await run(t, df))).run;
    const ja = entity(t, a.journal_id);
    assert.deepEqual([ja.fields.lookup, ja.fields.risk], [true, "low"]);
    assert.equal((t.hub.ai.hosts.get(a.id) as { kind: string }).kind, "read");
    const rm = crypto.randomUUID();
    await approve(t, rm, { title: "Clear cache", command: "rm -rf /srv/cache" });
    const b = (await json<{ run: InstantRun }>(await run(t, rm))).run;
    const jb = entity(t, b.journal_id);
    assert.deepEqual([jb.fields.lookup, jb.fields.risk], [undefined, "high"]);
    assert.match(String(jb.fields.rollback), /restore/i, "a destructive command without its own rollback gets the pre-flight one");
    assert.equal((t.hub.ai.hosts.get(b.id) as { kind: string }).kind, "change");
  } finally { t.cleanup(); }
});

test("instant actions: wrappers are made at run time for each shell and system, secrets filled first and quoted for where they go", async () => {
  const t = setup();
  const SECRET = `pa'ss"w$rd`;
  try {
    const quotes: string[] = [];
    t.hub.ai.hosts.fillSecrets = async (command, host, quote) => {
      quotes.push(quote ?? "none");
      return { command: command.replace(SECRET_REF, () => quoteSecret(quote ?? shellQuote(host.os), SECRET)), values: [SECRET] };
    };
    // bash and python on Linux and macOS: the line that runs is the reader alone, and the script goes on standard input.
    const BASH = `bash -c ${quoteSecret("posix", INSTANT_BASH_READER)}`;
    const PY = `python3 -c ${quoteSecret("posix", INSTANT_PYTHON_READER)}`;
    const cases: [Record<string, unknown>, (c: string, input?: string) => void][] = [
      [{ host: "nas", shell: "default", command: "sudo mount -a && echo {{secret:Mount}}" }, (c, i) => { assert.equal(c, `sudo mount -a && echo 'pa'\\''ss"w$rd'`); assert.equal(i, undefined); }],
      [{ host: "nas", shell: "bash", command: "sudo reboot" }, (c, i) => { assert.equal(c, BASH); assert.equal(i, `${INSTANT_MARK}\nsudo -n reboot`); }],
      [{ host: "nas", shell: "bash", command: "echo {{secret:Mount}}" }, (c, i) => { assert.equal(c, BASH); assert.equal(i, `${INSTANT_MARK}\necho 'pa'\\''ss"w$rd'`); }],
      [{ host: "nas", shell: "python", command: "p = {{secret:Mount}}\nprint('ok')" }, (c, i) => { assert.equal(c, PY); assert.equal(i, `${INSTANT_MARK}\np = "pa'ss\\"w$rd"\nprint('ok')`); }],
      [{ host: "desk-pc", shell: "default", command: "Restart-Service Spooler; '{{secret:Mount}}'" }, (c, i) => { assert.equal(c, `Restart-Service Spooler; ''pa''ss"w$rd''`); assert.equal(i, undefined); }],
    ];
    for (const [over, check] of cases) {
      const id = crypto.randomUUID();
      await approve(t, id, over);
      assert.equal((await run(t, id)).status, 200, JSON.stringify(over));
      check(t.calls.at(-1)!.command, t.calls.at(-1)!.input);
      // The secret is never on the line that runs: the machine's process list never shows it.
      if (over.shell !== "default") assert.ok(!t.calls.at(-1)!.command.includes("w$rd"));
      // The run and the journal keep the command as saved, with the secret's name and never its value.
      const row = t.hub.chatDb.prepare("SELECT command FROM ai_actions WHERE session_id = ? ORDER BY created_at DESC LIMIT 1").get(`instant-${id}`) as { command: string };
      assert.equal(row.command, over.command);
    }
    assert.deepEqual(quotes, ["posix", "posix", "python", "powershell"], "only commands that name a secret ask for one, each quoted for where it goes");
    // Python on Windows: PowerShell writes the script to a temp file, runs it and removes it; the script goes as base64.
    const id = crypto.randomUUID();
    await approve(t, id, { host: "desk-pc", shell: "python", command: "import os\nprint({{secret:Mount}})" });
    await run(t, id);
    const ps = t.calls.at(-1)!.command;
    assert.match(ps, /GetTempPath\(\)/);
    assert.match(ps, /& python \$f/);
    assert.match(ps, /Remove-Item -LiteralPath \$f -Force/);
    assert.match(ps, /exit \$code$/);
    const b64 = /FromBase64String\('([^']+)'\)/.exec(ps)![1];
    assert.equal(Buffer.from(b64, "base64").toString("utf8"), `import os\nprint(${JSON.stringify(SECRET)})`);
    assert.equal(quotes.at(-1), "python");
    // The wrappers themselves.
    assert.deepEqual(instantWrapper("default", "linux").wrap("uptime"), { command: "uptime" });
    assert.equal(instantWrapper("default", "windows").quote, "powershell");
    assert.deepEqual(instantWrapper("python", "macos").wrap("print(1)"), { command: PY, input: `${INSTANT_MARK}\nprint(1)` });
  } finally { t.cleanup(); }
});

test("instant actions: secrets are quoted as POSIX, PowerShell or a Python string", () => {
  assert.equal(quoteSecret("posix", "it's"), `'it'\\''s'`);
  assert.equal(quoteSecret("powershell", "it's ’"), `'it''s ’’'`);
  assert.equal(quoteSecret("python", "a\"b\\c\nd'"), `"a\\"b\\\\c\\nd'"`);
  assert.equal(shellQuote("windows"), "powershell");
  assert.equal(shellQuote("macos"), "posix");
});

test("instant actions: a secret that does not fill fails the run with the reason, and nothing runs", async () => {
  const t = setup();
  try {
    t.hub.ai.hosts.fillSecrets = async () => { throw new Error("no password manager is linked"); };
    const id = crypto.randomUUID();
    await approve(t, id, { command: "echo {{secret:Router}}" });
    const r = await run(t, id);
    assert.equal(r.status, 200);
    const { run: failed } = await json<{ run: InstantRun }>(r);
    assert.deepEqual([failed.state, failed.exit_code], ["failed", null]);
    assert.equal(instantResultLine(failed), "Failed.");
    assert.equal(t.calls.length, 0);
    assert.match(String((await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${failed.id}`))).run.output), /no password manager/);
    assert.equal(entity(t, id).fields.last_run && (entity(t, id).fields.last_run as { state: string }).state, "failed");
    // It is not left going: the next press runs again.
    assert.equal((await run(t, id)).status, 200);
  } finally { t.cleanup(); }
});

test("instant actions: running as root sends the sudo password, read only then, and the script on standard input, never on a command line", async () => {
  const PASSWORD = "correct horse battery";
  const t = setup({ result: (c) => ({ exit_code: 0, output: `echoed ${PASSWORD} by mistake`, timed_out: false, ms: 10 }) });
  try {
    const reads: string[] = [];
    t.hub.instant.readSecret = async (item) => { reads.push(item); return PASSWORD; };
    const BASH = `bash -c ${quoteSecret("posix", INSTANT_BASH_READER)}`;
    const PY = `python3 -c ${quoteSecret("posix", INSTANT_PYTHON_READER)}`;
    const id = crypto.randomUUID();
    const saved = await json<{ action: { fields: Record<string, unknown> } }>(await approve(t, id, { shell: "bash", command: "df -h /", as_root: true, sudo_item: "  Storage sudo  " }));
    assert.deepEqual([saved.action.fields.as_root, saved.action.fields.sudo_item], [true, "Storage sudo"]);
    // A command that only reads is still no lookup as root: root reads what no one else may.
    assert.deepEqual([saved.action.fields.reads_only, saved.action.fields.risk], [false, "medium"]);
    const nas = t.hub.ai.hosts.host("nas")!;
    const row = t.hub.db.prepare("SELECT digest FROM instant_approvals WHERE action_id = ?").get(id) as { digest: string };
    assert.equal(row.digest, instantDigest(id, nas, "bash", "df -h /", 120, { sudoItem: "Storage sudo" }));
    assert.deepEqual(reads, [], "nothing is read from the password manager when it is saved");
    const r = await json<{ run: InstantRun }>(await run(t, id));
    assert.equal(r.run.state, "done");
    assert.deepEqual(reads, ["Storage sudo"]);
    const call = t.calls.at(-1)!;
    assert.equal(call.command, `sudo -S -k -p '' ${BASH}`);
    assert.equal(call.input, `${PASSWORD}\n${INSTANT_SUDO_PAD}${INSTANT_MARK}\ndf -h /`);
    // The password is cut from the output, in the run and its stored row.
    const full = (await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${r.run.id}`))).run;
    assert.equal(full.output, "echoed [secret] by mistake");
    // Python as root; and without a sudo password item, sudo -n and no password line.
    const py = crypto.randomUUID();
    await approve(t, py, { shell: "python", command: "print(1)", as_root: true, sudo_item: "Storage sudo" });
    await run(t, py);
    assert.deepEqual([t.calls.at(-1)!.command, t.calls.at(-1)!.input], [`sudo -S -k -p '' ${PY}`, `${PASSWORD}\n${INSTANT_SUDO_PAD}${INSTANT_MARK}\nprint(1)`]);
    const nopw = crypto.randomUUID();
    const plain = await json<{ action: { fields: Record<string, unknown> } }>(await approve(t, nopw, { shell: "bash", command: "id -u", as_root: true, sudo_item: "" }));
    assert.deepEqual([plain.action.fields.as_root, plain.action.fields.sudo_item], [true, undefined]);
    await run(t, nopw);
    assert.deepEqual([t.calls.at(-1)!.command, t.calls.at(-1)!.input], [`sudo -n ${BASH}`, `${INSTANT_MARK}\nid -u`]);
    assert.deepEqual(reads, ["Storage sudo", "Storage sudo"]);
    // Saved again without running as root: neither field is kept, and the digest is the plain one.
    const back = await json<{ action: { fields: Record<string, unknown> } }>(await approve(t, nopw, { shell: "bash", command: "id -u" }, false));
    assert.deepEqual([back.action.fields.as_root, back.action.fields.sudo_item], [undefined, undefined]);
    assert.equal((t.hub.db.prepare("SELECT digest FROM instant_approvals WHERE action_id = ?").get(nopw) as { digest: string }).digest, instantDigest(nopw, nas, "bash", "id -u", 120));
    await run(t, nopw);
    assert.deepEqual([t.calls.at(-1)!.command, t.calls.at(-1)!.input], [BASH, `${INSTANT_MARK}\nid -u`]);
  } finally { t.cleanup(); }
});

test("instant actions: running as root is refused where it cannot run, and changing it or its sudo item takes the approval away", async () => {
  const t = setup();
  try {
    t.hub.instant.readSecret = async () => "pw-one";
    const win = await approve(t, crypto.randomUUID(), { host: "desk-pc", shell: "python", command: "print(1)", as_root: true });
    assert.equal(win.status, 422);
    assert.match((await json(win)).error, /Run as root is for Linux and Mac machines\. On Windows/);
    const dflt = await approve(t, crypto.randomUUID(), { shell: "default", command: "id -u", as_root: true });
    assert.equal(dflt.status, 422);
    assert.match((await json(dflt)).error, /Choose one of them as the shell/);
    const id = crypto.randomUUID();
    for (const [k, v] of [["sudo_item", "Other sudo"], ["as_root", false], ["shell", "default"]] as const) {
      await approve(t, id, { shell: "bash", command: "id -u", as_root: true, sudo_item: "Storage sudo" }, true);
      assert.ok(entity(t, id).fields.approved_at, k);
      await t.api(`/entities/${id}`, { method: "PATCH", json: { fields: { [k]: v } } });
      assert.equal(entity(t, id).fields.approved_at, undefined, k);
      const r = await run(t, id);
      // Root with the default shell cannot run at all: the run says why, as for a shell the machine does not offer.
      if (k === "shell") { assert.equal(r.status, 422); assert.match((await json(r)).error, /Choose one of them as the shell/); continue; }
      assert.equal(r.status, 409, k);
      assert.equal((await json(r)).reason, "changed", k);
    }
    // A sudo password the password manager cannot give fails the run with the reason, and nothing runs.
    await approve(t, id, { shell: "bash", command: "id -u", as_root: true, sudo_item: "Storage sudo" });
    const before = t.calls.length;
    t.hub.instant.readSecret = async () => { throw new Error("\"Storage sudo\" is not an item that may be used"); };
    const failed = (await json<{ run: InstantRun }>(await run(t, id))).run;
    assert.equal(failed.state, "failed");
    assert.match(String((await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${failed.id}`))).run.output), /^Could not read the sudo password from Storage sudo: "Storage sudo" is not an item/);
    // A password with a line break would leave the rest of it to the script: refused.
    t.hub.instant.readSecret = async () => "one\ntwo";
    const broken = (await json<{ run: InstantRun }>(await run(t, id))).run;
    assert.equal(broken.state, "failed");
    assert.match(String((await json<{ run: InstantRun }>(await t.api(`/instant-actions/${id}/runs/${broken.id}`))).run.output), /line break/);
    assert.equal(t.calls.length, before, "nothing ran");
  } finally { t.cleanup(); }
});

test("instant actions: a long run answers 202 and is followed; one at a time; a lost press is never run twice", async () => {
  let release: (r: RunResult) => void = () => {};
  const t = setup({ result: () => new Promise<RunResult>((res) => { release = res; }) });
  try {
    t.hub.instant.holdMs = 30;
    const id = crypto.randomUUID();
    await approve(t, id);
    const first = await run(t, id, { request_id: "press-1" });
    assert.equal(first.status, 202);
    const going = (await json<{ run: InstantRun }>(first)).run;
    assert.equal(going.state, "running");
    assert.equal(instantResultLine(going), "Running.");
    assert.equal((entity(t, id).fields.last_run as { state: string }).state, "running");
    // The same press again (its answer was lost): the run it started, not a second one.
    const again = await run(t, id, { request_id: "press-1" });
    assert.equal(again.status, 202);
    assert.equal((await json<{ run: InstantRun }>(again)).run.id, going.id);
    // Another press while it runs: 409 with that run.
    const busy = await run(t, id, { request_id: "press-2" });
    assert.equal(busy.status, 409);
    assert.equal((await json<{ run: InstantRun }>(busy)).run.id, going.id);
    assert.equal(t.calls.length, 1, "one run");
    // Followed: the read holds until it ends.
    const followed = t.api(`/instant-actions/${id}/runs/${going.id}?wait=20`);
    await new Promise((r) => setTimeout(r, 20));
    release({ exit_code: 1, output: "Job for nginx.service failed", timed_out: false, ms: 800 });
    const ended = (await json<{ run: InstantRun }>(await followed)).run;
    assert.deepEqual([ended.state, ended.exit_code, ended.output], ["failed", 1, "Job for nginx.service failed"]);
    assert.equal(instantResultLine(ended), "Failed with exit code 1.");
    assert.equal((entity(t, id).fields.last_run as { state: string }).state, "failed");
    // The press that was lost is still answered with its run, now ended.
    const late = await run(t, id, { request_id: "press-1" });
    assert.equal(late.status, 200);
    assert.equal((await json<{ run: InstantRun }>(late)).run.id, going.id);
    assert.equal(t.calls.length, 1);
    // A request_id is text of up to 100 characters.
    assert.equal((await run(t, id, { request_id: "x".repeat(101) })).status, 422);
  } finally { release({ exit_code: 0, output: "", timed_out: false, ms: 1 }); await new Promise((r) => setTimeout(r, 30)); t.cleanup(); }
});

test("instant actions: stopped at its time limit, a run is interrupted and may be half done", async () => {
  const t = setup({ result: () => ({ exit_code: null, output: "partial", timed_out: true, ms: 600_400 }) });
  try {
    const id = crypto.randomUUID();
    await approve(t, id, { timeout_s: 600 });
    const done = (await json<{ run: InstantRun }>(await run(t, id))).run;
    assert.deepEqual([done.state, done.timed_out, done.exit_code], ["interrupted", true, null]);
    assert.equal(t.calls[0].timeoutS, 600);
    assert.equal(instantResultLine(done, 600), "Stopped after 10 minutes. It may be half done.");
    assert.ok(done.ended_at);
    assert.equal(entity(t, done.journal_id).fields.outcome, "interrupted");
    assert.equal((entity(t, id).fields.last_run as { timed_out?: boolean }).timed_out, true);
  } finally { t.cleanup(); }
});

test("instant actions: SSH failing to reach a machine reads as could not reach it; on the hub's own machine 255 is the command's", async () => {
  const t = setup({ result: () => ({ exit_code: 255, output: "ssh: connect to host nas.lan port 22: No route to host", timed_out: false, ms: 3000 }) });
  try {
    const nas = crypto.randomUUID();
    await approve(t, nas);
    const a = (await json<{ run: InstantRun }>(await run(t, nas))).run;
    assert.equal(instantResultLine(a), "Could not reach nas.");
    const server = crypto.randomUUID();
    await approve(t, server, { host: "server" });
    const b = (await json<{ run: InstantRun }>(await run(t, server))).run;
    assert.equal(b.local, true);
    assert.equal(instantResultLine(b), "Failed with exit code 255.");
    assert.equal((entity(t, server).fields.last_run as { local?: boolean }).local, true);
  } finally { t.cleanup(); }
});

test("instant actions: a machine changed in Machines takes its approvals away; one gone cannot run; never and taken back say never", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    await approve(t, id);
    await approve(t, other, { host: "desk-pc", command: "Restart-Service Spooler" });
    // PUT /machines with nas at a new address: its action needs the slide again, desk-pc's does not.
    const put = await t.api("/machines", { method: "PUT", json: { machines: [{ name: "nas", ssh: "admin@10.0.0.9" }, { name: "server", local: true }, { name: "desk-pc", ssh: "robin@desk-pc.lan", os: "windows" }] } });
    assert.equal(put.status, 200);
    assert.equal(entity(t, id).fields.approved_at, undefined);
    assert.ok(entity(t, other).fields.approved_at);
    const r = await run(t, id);
    assert.equal(r.status, 409);
    assert.deepEqual([(await json(r)).reason], ["machine_changed"]);
    // Saved again with the slide, it runs.
    await approve(t, id, {}, false);
    assert.equal((await run(t, id)).status, 200);
    // hosts.json changed by hand (no PUT): the run itself finds the machine changed.
    fs.writeFileSync(t.hub.cfg.hostsFile, JSON.stringify([{ name: "nas", ssh: "admin@nas.lan", os: "macos" }, { name: "server", local: true }, { name: "desk-pc", ssh: "robin@desk-pc.lan", os: "windows" }]));
    t.hub.ai.hosts.forget();
    const changed = await run(t, id);
    assert.equal(changed.status, 409);
    assert.equal((await json(changed)).reason, "machine_changed");
    assert.equal(entity(t, id).fields.approved_at, undefined, "and the action shows it");
    // A machine taken out of Machines: it cannot run there at all.
    await t.api("/machines", { method: "PUT", json: { machines: [{ name: "server", local: true }] } });
    assert.equal(entity(t, other).fields.approved_at, undefined);
    const gone = await run(t, other);
    assert.equal(gone.status, 422);
    assert.match((await json(gone)).error, /desk-pc is not in Machines any more/);
    // Taken back by the owner: never, until saved again.
    const third = crypto.randomUUID();
    await approve(t, third, { host: "server" });
    const back = await t.api(`/instant-actions/${third}/unapprove`, { method: "POST", json: {} });
    assert.equal(back.status, 200);
    assert.equal((await json(back)).action.fields.approved_at, undefined);
    const never = await run(t, third);
    assert.deepEqual([never.status, (await json(never)).reason], [409, "never"]);
  } finally { t.cleanup(); }
});

test("instant actions: a deleted action never runs; Undo brings it back still approved", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    await approve(t, id);
    await t.api(`/entities/${id}`, { method: "DELETE" });
    assert.ok(t.hub.db.prepare("SELECT 1 FROM instant_approvals WHERE action_id = ?").get(id), "a soft delete keeps the approval");
    const r = await run(t, id);
    assert.equal(r.status, 404);
    assert.match((await json(r)).error, /was deleted/);
    await t.api(`/entities/${id}`, { method: "PATCH", json: { fields: { deleted_at: null } } });
    assert.ok(entity(t, id).fields.approved_at);
    assert.equal((await run(t, id)).status, 200);
  } finally { t.cleanup(); }
});

test("instant actions: at start, a run the last hub left going is interrupted, its journal entry and the action's last run too", async () => {
  let release: (r: RunResult) => void = () => {};
  const t = setup({ result: () => new Promise<RunResult>((res) => { release = res; }) });
  try {
    t.hub.instant.holdMs = 10;
    const id = crypto.randomUUID();
    await approve(t, id);
    const going = (await json<{ run: InstantRun }>(await run(t, id))).run;
    assert.equal(going.state, "running");
    // A new hub on the same data, as after a restart.
    const cfg = loadConfig({ ...t.hub.cfg } as any);
    const next = createHub(cfg);
    try {
      assert.equal(next.ai.hosts.recoverInterrupted(), 1);
      assert.equal(next.instant.recover(), 1);
      const lr = next.store.get(id)!.fields.last_run as { state: string; timed_out?: boolean };
      assert.equal(lr.state, "interrupted");
      assert.equal(instantResultLine(lr), "Stopped when the hub restarted. It may be half done.");
      assert.equal(next.store.get(going.journal_id)!.fields.outcome, "interrupted");
      const runs = next.instant.runs(id, 10);
      assert.deepEqual([runs[0].state, runs[0].ended_at], ["interrupted", undefined]);
      // Still approved: a restart changes no machine.
      assert.ok(next.store.get(id)!.fields.approved_at);
    } finally { next.close(); }
  } finally { release({ exit_code: 0, output: "", timed_out: false, ms: 1 }); await new Promise((r) => setTimeout(r, 30)); t.cleanup(); }
});

test("instant actions: the assistant's calls are refused, whatever way they come", async () => {
  const t = setup();
  try {
    for (const [m, p] of [["POST", "/instant-actions/x/approve"], ["POST", "/instant-actions/x/unapprove"], ["POST", "/instant-actions/x/run"], ["POST", "/instant-actions/%78/run"], ["POST", "/instant-%61ctions/x/run"]] as const) {
      assert.notEqual(refuseToolCall(m, p), null, `${m} ${p}`);
    }
    assert.equal(refuseToolCall("GET", "/instant-actions/hosts"), null, "reading is not refused");
    const id = crypto.randomUUID();
    await approve(t, id);
    for (const what of ["approve", "unapprove", "run"]) {
      const r = await approve(t, id, {}, false, { "x-ea-origin": "assistant" }).then(() => t.api(`/instant-actions/${id}/${what}`, { method: "POST", json: what === "approve" ? { fields: fields() } : {}, headers: { "x-ea-origin": "assistant" } }));
      assert.equal(r.status, 403, what);
    }
    assert.equal(t.calls.length, 0);
    // The tools' own way in, through the hub's API caller.
    const api = (t.hub.ai as unknown as { api: (m: string, p: string, b?: unknown) => Promise<{ status: number }> }).api;
    assert.equal((await api("POST", `/instant-actions/${id}/run`, {})).status, 403);
    assert.equal((await api("POST", `/instant-actions/${id}/approve`, { fields: fields(), create: true })).status, 403);
    assert.equal(t.calls.length, 0, "nothing ran");
  } finally { t.cleanup(); }
});

test("instant actions: off with host commands (409) and with Machines (404)", async () => {
  const t = setup({ hub: { hostActions: false } });
  try {
    for (const [m, p] of [["GET", "/instant-actions/hosts"], ["POST", `/instant-actions/${crypto.randomUUID()}/approve`], ["POST", "/instant-actions/x/run"], ["GET", "/instant-actions/x/runs"]] as const) {
      const r = await t.api(p, { method: m, ...(m === "POST" ? { json: { fields: fields(), create: true } } : {}) });
      assert.equal(r.status, 409, p);
      assert.equal((await json(r)).error, "Commands on machines are off on this hub.");
    }
  } finally { t.cleanup(); }
  const u = setup();
  try {
    u.hub.modules.set({ homelab: false });
    const r = await u.api("/instant-actions/hosts");
    assert.equal(r.status, 404);
    assert.equal((await json(r)).module, "homelab");
  } finally { u.cleanup(); }
});

test("instant actions: wiping every chat takes the runs, and each action's last run with them; the journal stays", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    await approve(t, id);
    const done = (await json<{ run: InstantRun }>(await run(t, id))).run;
    assert.ok(entity(t, id).fields.last_run);
    const r = await t.api("/ai/sessions", { method: "DELETE", json: { confirm: "wipe all chats" } });
    assert.equal(r.status, 200);
    assert.equal(entity(t, id).fields.last_run, undefined);
    assert.deepEqual((await json<{ runs: InstantRun[] }>(await t.api(`/instant-actions/${id}/runs`))).runs, []);
    assert.equal(entity(t, done.journal_id).fields.outcome, "done");
    assert.ok(entity(t, id).fields.approved_at, "still saved to run");
  } finally { t.cleanup(); }
});

test("instant actions: search finds an action by its title", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    await approve(t, id, { title: "Flush the DNS cache", command: "resolvectl flush-caches" });
    const hits = (await json<{ hits: { id: string; kind: string }[] }>(await t.api("/search?q=flush"))).hits;
    assert.ok(hits.some((h) => h.id === id && h.kind === "instant_action"));
  } finally { t.cleanup(); }
});
