import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeHub } from "./helpers.js";
// Each case is a way the assistant failed on real Tech alerts (2026-11-25 to 12-02); each fails on the code before.
const R = new URL("..", import.meta.url).href.replace(/\/$/, "");
const { buildBackends, setBackendOverride } = await import(`${R}/src/ai/backends.ts`);
const { loadConfig } = await import(`${R}/src/config.ts`);
const { unixReadBlocker, isReadOnly } = await import(`${R}/src/ai/hosts.ts`);
const { readCutOff } = await import(`${R}/src/ai/tools.ts`);
const { readTroubleLine, readMachineInfo } = await import(`${R}/src/machineinfo.ts`);
const { hostSensorTick } = await import(`${R}/src/hostsensors.ts`);
const { proposeMonitorFix } = await import(`${R}/src/tech.ts`);
const { proposeSensorFix } = await import(`${R}/src/sensors.ts`);

function ndjson(lines: unknown[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const l of lines) c.enqueue(enc.encode(JSON.stringify(l) + "\n")); c.close(); } });
  return new Response(body, { status: 200 });
}

function ollama() {
  process.env.EA_NO_DOTENV = "1";
  const cfg = loadConfig({ dataDir: "/nonexistent-probe", token: "x".repeat(32), ollamaUrl: "http://127.0.0.1:9", ollamaModel: "m", anthropicApiKey: "", adapterUrl: "", openaiUrl: "" } as any);
  return buildBackends(cfg).ollama!;
}

test("a tool call the model wrote malformed is asked for once more instead of ending the reply", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify({ error: "XML syntax error on line 16: element <parameter> closed by </function>" }), { status: 500 });
    return ndjson([{ message: { content: "", tool_calls: [{ function: { name: "run_command", arguments: { host: "core", command: "df -h" } } }] } }, { done: true, prompt_eval_count: 5, eval_count: 3 }]);
  }) as any;
  try {
    const r = await ollama().streamTools!([{ role: "user", content: "why is the disk full?" }], [], () => {});
    assert.equal(calls, 2);
    assert.equal(r.tool_calls?.[0]?.function.name, "run_command");
  } finally { globalThis.fetch = real; }
});

test("a second malformed tool call, or another server error, still fails the reply", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(JSON.stringify({ error: "XML syntax error on line 2" }), { status: 500 }); }) as any;
  try {
    await assert.rejects(ollama().streamTools!([{ role: "user", content: "x" }], [], () => {}), /XML syntax error/);
    assert.equal(calls, 2, "asked twice, not more");
    calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("model runner crashed", { status: 500 }); }) as any;
    await assert.rejects(ollama().streamTools!([{ role: "user", content: "x" }], [], () => {}), /500/);
    assert.equal(calls, 1, "only a malformed tool call is asked again");
  } finally { globalThis.fetch = real; }
});

test("a Mac or Linux read the hub holds goes back once with the plain form that runs at once", () => {
  assert.match(unixReadBlocker("launchctl print gui/$(id -u)/com.example.verify", "mac")!, /launchctl list <label>/);
  assert.match(unixReadBlocker("ls -la /Users/$(whoami)/Library/LaunchAgents", "mac")!, /run `whoami` on its own first/);
  assert.equal(unixReadBlocker("rm -rf $(pwd)", "linux"), null, "a change is never handed back as a read");
  assert.equal(unixReadBlocker("df -h", "linux"), null, "a read that runs needs no hint");
  assert.equal(unixReadBlocker("Get-ChildItem C:\\", "windows"), null);
  assert.equal(isReadOnly("launchctl list com.example.verify", "mac"), true, "the plain form it is pointed to runs at once");
});

test("a read cut off at the time limit tells the model not to send the same wide scan again", () => {
  const s = readCutOff(60);
  assert.match(s, /Cut off after 60 s/);
  assert.match(s, /never guess/);
  assert.match(s, /du -x -d 1/);
  assert.match(s, /lookup: true/);
  assert.doesNotMatch(s, /[\u2013\u2014]/);
});

test("a machine that refuses the hub's key is said once, with add_machine as the fix, and forgotten when it reads again", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "server", local: true }, { name: "nas", ssh: "jamie@10.0.0.6" }]));
    let refuse = true;
    const run = async (dest: string) => dest === "jamie@10.0.0.6" && refuse
      ? { code: 255, stdout: "", stderr: "jamie@10.0.0.6: Permission denied (publickey,password,keyboard-interactive).\n" }
      : { code: 0, stdout: "cpu 3\nmem 20\n", stderr: "" };
    await hostSensorTick(t.hub, run as never, new Date("2026-11-26T10:00:00Z"));
    await hostSensorTick(t.hub, run as never, new Date("2026-11-26T10:10:00Z"));
    const info = readMachineInfo(t.hub).nas;
    assert.match(info.read_error, /Permission denied \(publickey/);
    assert.equal(info.read_error_since, "2026-11-26T10:00:00.000Z", "since the first failure, not the last");
    const line = readTroubleLine(info, "nas");
    assert.match(line, /refuses the hub's SSH key/);
    assert.match(line, /add_machine/);
    assert.match(line, /do not send any/);
    assert.equal(readTroubleLine({ read_error: "ssh: connect to host 10.0.0.6 port 22: No route to host" }, "nas"), 'The hub has not been able to read nas: "ssh: connect to host 10.0.0.6 port 22: No route to host".');
    refuse = false;
    await hostSensorTick(t.hub, run as never, new Date("2026-11-26T10:20:00Z"));
    assert.equal(readMachineInfo(t.hub).nas.read_error, null);
    assert.equal(readTroubleLine(readMachineInfo(t.hub).nas, "nas"), "");
  } finally { t.cleanup(); }
});

/** What the model is asked, caught at the backend. */
async function promptOf(t: ReturnType<typeof makeHub>, start: () => { session_id: string }): Promise<string> {
  const seen: string[] = [];
  const answer = async (messages: { role: string; content: string }[]) => { seen.push(messages.filter((m) => m.role === "user").map((m) => m.content).join("\n")); return { text: "ok", usage: {} }; };
  setBackendOverride({ name: "ollama", model: "m", chat: answer, stream: (m: any, on: (s: string) => void) => answer(m).then((r) => { on(r.text); return r; }), streamTools: (m: any) => answer(m).then((r) => ({ ...r, tool_calls: [] })), probe: async () => true } as any);
  try {
    const { session_id } = start();
    for (let i = 0; i < 150 && (!seen.length || t.hub.ai.working.has(session_id)); i++) await new Promise((r) => setTimeout(r, 20));
    return seen.join("\n");
  } finally { setBackendOverride(null); }
}

test("the look into a stale reading starts from why the hub cannot read the machine", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "server", local: true }, { name: "nas", ssh: "jamie@10.0.0.6" }]));
    const run = async (dest: string) => dest === "jamie@10.0.0.6" ? { code: 255, stdout: "", stderr: "Permission denied (publickey).\n" } : { code: 0, stdout: "cpu 3\n", stderr: "" };
    await hostSensorTick(t.hub, run as never);
    t.hub.store.create("sensor", { name: "nas.memory.used", unit: "%", location: "nas", max: 95, alert: true, state: "stale", last_value: 40, last_at: "2026-11-26T09:50:00Z" });
    const prompt = await promptOf(t, () => proposeSensorFix(t.hub, "nas.memory.used"));
    assert.match(prompt, /refuses the hub's SSH key/);
    assert.match(prompt, /add_machine/);
  } finally { t.cleanup(); }
});

test("the look into a check that is down says the VM is stopped on its host, and what the owner noted before", async () => {
  const t = makeHub();
  try {
    fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify([{ name: "server", local: true }, { name: "pve", ssh: "root@10.0.0.9" }]));
    const out = ["mem 30", "os Proxmox VE 8.0.3", `pvevm ${JSON.stringify({ vmid: 104, name: "DC2", status: "stopped", cpu: 0, cpus: 2 })}`].join("\n");
    await hostSensorTick(t.hub, (async () => ({ code: 0, stdout: out, stderr: "" })) as never);
    const m = t.hub.store.create("monitor", { name: "DC2 LDAP", type: "tcp", target: "10.0.0.12:389", host: "dc2", enabled: true, state: "down", last_error: "no route to the machine" });
    t.hub.store.create("incident", { monitor_id: m.id, name: "DC2 LDAP", opened_at: "2026-11-19T04:00:00Z", closed_at: "2026-11-27T08:00:00Z", acknowledged_at: "2026-11-24T22:00:00Z", ack_note: "Will repair when on site on Friday" });
    t.hub.store.create("incident", { monitor_id: m.id, name: "DC2 LDAP", opened_at: "2026-12-01T08:00:00Z", last_error: "no route to the machine" });
    const prompt = await promptOf(t, () => proposeMonitorFix(t.hub, m.id));
    assert.match(prompt, /virtual machine on pve, and pve lists it as stopped/);
    assert.match(prompt, /stopped on purpose, with read-only commands on pve \(qm list/);
    assert.match(prompt, /the check needs turning off, not a fix/);
    assert.match(prompt, /When it was down before, the owner noted: .*Will repair when on site on Friday/);
  } finally { t.cleanup(); }
});
