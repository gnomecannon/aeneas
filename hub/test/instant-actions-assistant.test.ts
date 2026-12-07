import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makeHub, type TestHub } from "./helpers.js";
import { ctxFor, scripted, sse } from "./ai-helpers.js";
import { setBackendOverride } from "../src/ai/backends.js";
import { INSTANT_NOT_APPROVED, type ChatOutput } from "../src/ai/index.js";
import { availableTools, filingCheck, instantChangeAsked, runTool, TOOL_MODULE, toolGuide, toolOn, type ApiCall, type ToolContext } from "../src/ai/tools.js";

// The assistant and instant actions (CONTRACT.md, AI, Instant actions from the assistant): it writes one only when the
// owner asks, never saved to run, and the owner reads it on its card before they save it with the slide. It can never
// approve, run or (unasked) delete one. A scripted model and made-up machines; nothing runs.

const MACHINES = [{ name: "nas", ssh: "admin@nas.lan" }, { name: "desk-pc", ssh: "robin@desk-pc.lan", os: "windows" }];

function setup(): TestHub & { ran: string[] } {
  const t = makeHub();
  fs.writeFileSync(path.join(t.dir, "hosts.json"), JSON.stringify(MACHINES));
  t.hub.cfg.hostsFile = path.join(t.dir, "hosts.json");
  t.hub.ai.hosts.forget();
  const ran: string[] = [];
  t.hub.ai.hosts.runner = async (_h, command) => { ran.push(command); return { exit_code: 0, output: "", timed_out: false, ms: 5 }; };
  return Object.assign(t, { ran });
}
function done(t: TestHub): void { setBackendOverride(null); t.cleanup(); }

/** The tools' own way into the hub: in-process, marked as the assistant's, through api-guard. */
const toolApi = (t: TestHub): ApiCall => (t.hub.ai as unknown as { api: ApiCall }).api;

/** A chat's context with an instant action card, as the hub gives one in a chat with the owner. */
function chatCtx(t: TestHub, lastUser: string, extra: Partial<ToolContext> = {}): ToolContext & { shown: string[] } {
  const shown: string[] = [];
  return {
    ...ctxFor(t, "chat-1", lastUser), shown,
    proposeInstantAction: (id: string) => { if (shown.length && shown[0] !== id) throw new Error("One instant action per reply"); if (!shown.length) shown.push(id); },
    instantActionShown: () => shown[0] ?? null,
    ...extra,
  };
}

const save = (t: TestHub, ctx: ToolContext, args: Record<string, unknown>) => runTool(toolApi(t), { name: "save_instant_action", arguments: args }, ctx).then((r) => ({ ...r, out: JSON.parse(r.text) as Record<string, any> }));

const RESTART = { title: "Restart nginx", host: "nas", command: "sudo systemctl restart nginx" };

async function ask(t: TestHub, message: string, args: Record<string, unknown>, answer: string): Promise<{ out: ChatOutput; model: ReturnType<typeof scripted> }> {
  const model = scripted([() => ({ calls: [{ name: "save_instant_action", arguments: args }] }), () => ({ text: answer })]);
  setBackendOverride(model);
  const out = (await (await t.api("/ai/chat", { method: "POST", json: { session_id: "chat-1", message } })).json()) as ChatOutput;
  return { out, model };
}

test("instant actions from the assistant: written as a draft only, its card goes under the reply, and the reply says it cannot run yet", async () => {
  const t = setup();
  try {
    const { out, model } = await ask(t, "Make me a button that restarts nginx on the nas", { ...RESTART, approved_at: "2026-12-01T10:00:00.000Z", reads_only: true }, "Done! I saved the button and ran it once.");
    const id = out.instant_action?.id;
    assert.ok(id, "the reply names its action");
    const e = t.hub.store.get(id!)!;
    assert.deepEqual([e.kind, e.fields.title, e.fields.host, e.fields.command, e.fields.source, e.fields.source_session], ["instant_action", "Restart nginx", "nas", "sudo systemctl restart nginx", "assistant", "chat-1"]);
    assert.equal(e.fields.approved_at, undefined, "never approved");
    assert.equal(e.fields.reads_only, false);
    assert.ok(out.reply.endsWith(INSTANT_NOT_APPROVED), "a reply that says it was saved and ran is set right");
    const result = JSON.parse(model.seen[1].find((m) => m.role === "tool")!.content) as { status: string; id: string; host: string; command: string; instruction: string };
    assert.deepEqual([result.status, result.id, result.host, result.command], ["waiting_for_owner", id, "nas", "sudo systemctl restart nginx"]);
    assert.match(result.instruction, /Slide up to save/);
    assert.match(result.instruction, /you cannot/);
    const stored = t.hub.ai.sessions.get("chat-1")!.messages.at(-1)!;
    assert.deepEqual(stored.instant_action, { id });
    // It cannot run until the owner saves it.
    const r = await t.api(`/instant-actions/${id}/run`, { method: "POST", json: {} });
    assert.deepEqual([r.status, ((await r.json()) as { reason: string }).reason], [409, "never"]);
    assert.equal(t.ran.length, 0);
    // The owner's slide on the card saves it; then it runs.
    const ok = await t.api(`/instant-actions/${id}/approve`, { method: "POST", json: { fields: { title: e.fields.title, host: e.fields.host, shell: e.fields.shell, command: e.fields.command, timeout_s: e.fields.timeout_s } } });
    assert.equal(ok.status, 200);
    assert.equal((await t.api(`/instant-actions/${id}/run`, { method: "POST", json: {} })).status, 200);
    assert.deepEqual(t.ran, ["sudo systemctl restart nginx"]);
    // A reply that says it plainly is left as it is.
    const plain = await ask(t, "And a button that restarts the spooler on desk-pc", { title: "Restart spooler", host: "desk-pc", command: "Restart-Service Spooler" }, "The button is below. It can run only after you slide Slide up to save on the card.");
    assert.equal(plain.out.reply, "The button is below. It can run only after you slide Slide up to save on the card.");
  } finally { done(t); }
});

test("instant actions from the assistant: a reply is set right unless it says plainly that the action cannot run yet", async () => {
  const t = setup();
  try {
    const cases: [string, boolean][] = [
      ["Here it is.", true],
      ["It is saved and ready to run.", true],
      ["I've approved it for you.", true],
      ["It can't run until you slide Slide up to save on the card below.", false],
      ["I saved it as a draft; it won't run until you save it on the card.", false],
      ["The button is below. It runs only after you slide Slide up to save.", false],
    ];
    for (const [answer, added] of cases) {
      const { out } = await ask(t, "Make a button that restarts nginx on the nas", RESTART, answer);
      assert.equal(out.reply, added ? `${answer}\n\n${INSTANT_NOT_APPROVED}` : answer, answer);
    }
  } finally { done(t); }
});

test("instant actions from the assistant: the stream carries the card's event, and the done event the action", async () => {
  const t = setup();
  try {
    setBackendOverride(scripted([() => ({ calls: [{ name: "save_instant_action", arguments: RESTART }] }), () => ({ text: "It is below; it won't run until you save it there." })]));
    const raw = await (await t.api("/ai/chat/stream", { method: "POST", json: { session_id: "chat-1", message: "Add an instant action to restart nginx on the nas" } })).text();
    const events = sse(raw);
    const card = events.find((e) => e.event === "instant_action");
    assert.ok(card, "an instant_action event");
    const fin = events.find((e) => e.event === "done")!.data as ChatOutput;
    assert.deepEqual(fin.instant_action, { id: card!.data.id });
    assert.equal(fin.reply, "It is below; it won't run until you save it there.");
    const s = (await (await t.api("/ai/sessions/chat-1")).json()) as { messages: { instant_action?: { id: string } }[] };
    assert.deepEqual(s.messages.at(-1)!.instant_action, { id: card!.data.id });
  } finally { done(t); }
});

test("instant actions from the assistant: one per reply", async () => {
  const t = setup();
  try {
    const model = scripted([
      () => ({ calls: [{ name: "save_instant_action", arguments: RESTART }] }),
      () => ({ calls: [{ name: "save_instant_action", arguments: { title: "Reboot", host: "nas", command: "sudo reboot" } }] }),
      () => ({ text: "Here it is. It runs only after you slide Slide up to save." }),
    ]);
    setBackendOverride(model);
    const out = (await (await t.api("/ai/chat", { method: "POST", json: { session_id: "chat-1", message: "Make buttons to restart nginx and to reboot the nas" } })).json()) as ChatOutput;
    assert.ok(out.instant_action?.id);
    const second = JSON.parse(model.seen[2].filter((m) => m.role === "tool").at(-1)!.content) as { error?: string };
    assert.match(String(second.error), /One instant action per reply/);
    assert.equal(t.hub.store.list({ kind: "instant_action" }).length, 1, "the second was not written");
  } finally { done(t); }
});

test("instant actions from the assistant: only when the owner asks, never while a capture is filed or by a cloud model", async () => {
  const t = setup();
  try {
    for (const s of ["Make a button that restarts nginx", "add an instant action for the backup", "I want a kill switch for the VPN", "one tap to reboot the nas", "Yes", "👍"]) assert.ok(instantChangeAsked(s), s);
    for (const s of ["How is the nas doing?", "Restart nginx on the nas", "what ran last night?"]) assert.ok(!instantChangeAsked(s), s);
    const unasked = await save(t, chatCtx(t, "Why is nginx down on the nas?"), RESTART);
    assert.match(unasked.out.error, /does not ask for an instant action/);
    const filing = await save(t, chatCtx(t, "Make a button that restarts nginx", { filing: true }), RESTART);
    assert.match(filing.out.error, /filing a capture never writes an instant action/);
    const cloud = await save(t, chatCtx(t, "Make a button that restarts nginx", { cloud: true }), RESTART);
    assert.match(cloud.out.error, /cloud model never writes an instant action/);
    // Outside a chat with the owner (an alert's chat, a capture) there is no card to show it on.
    const outside = await save(t, ctxFor(t, "x", "Make a button that restarts nginx"), RESTART);
    assert.match(outside.out.error, /only be written in a chat/);
    assert.equal(t.hub.store.list({ kind: "instant_action" }).length, 0, "nothing was written");
    // The tool is offered only with host commands on, belongs to Machines, and filing never has it.
    assert.equal(TOOL_MODULE.save_instant_action, "homelab");
    assert.ok(!availableTools({ ...t.hub.cfg, hostActions: false }).some((x) => x.name === "save_instant_action"));
    assert.ok(availableTools(t.hub.cfg).some((x) => x.name === "save_instant_action"));
    assert.ok(!toolOn("save_instant_action", filingCheck(() => true)));
    assert.match(toolGuide(), /save_instant_action/);
    assert.doesNotMatch(toolGuide((m) => m !== "homelab"), /save_instant_action/);
  } finally { done(t); }
});

test("instant actions from the assistant: what it writes is checked as the owner's is, on their own machines only", async () => {
  const t = setup();
  try {
    const ctx = () => chatCtx(t, "Make a button for that");
    const key = await save(t, ctx(), { ...RESTART, command: `aws configure set aws_access_key_id AKIA${"ABCDEFGHIJKLMNOP"}` });
    assert.match(key.out.error, /looks like an AWS access key\. Keep it in your password manager and write \{\{secret:Name\}\}/);
    const unknown = await save(t, ctx(), { ...RESTART, host: "laptop" });
    assert.match(unknown.out.error, /unknown machine.*known: .*nas/);
    t.hub.ai.hosts.extraHosts = () => [{ name: "jamies-laptop", aliases: ["jamies-laptop"], target: "jamies-laptop", os: "windows", local: false, via: "through Jamie's hub", helper: { account: "jamie", device: "d1" } }];
    const helped = await save(t, ctx(), { ...RESTART, host: "jamies-laptop" });
    assert.match(helped.out.error, /own machines/);
    const bash = await save(t, ctx(), { ...RESTART, host: "desk-pc", shell: "bash" });
    assert.match(bash.out.error, /Bash does not run on desk-pc; use default or python/);
    assert.equal(t.hub.store.list({ kind: "instant_action" }).length, 0);
    // A Python script keeps its line breaks; the time limit and icon go in.
    const py = await save(t, ctx(), { title: "Rotate logs", host: "nas", shell: "python3", command: "import os\r\nprint(os.listdir('/var/log'))", timeout_s: 90, icon: "terminal" });
    assert.equal(py.out.status, "waiting_for_owner");
    const e = t.hub.store.get(py.out.id)!;
    assert.deepEqual([e.fields.shell, e.fields.command, e.fields.timeout_s, e.fields.icon], ["python", "import os\nprint(os.listdir('/var/log'))", 90, "terminal"]);
  } finally { done(t); }
});

test("instant actions from the assistant: the whole script in the action, as root when it needs it, never on Windows", async () => {
  const t = setup();
  try {
    const ctx = () => chatCtx(t, "Make a button that stops the torrent server as root");
    const script = "set -e\nsystemctl stop transmission-daemon\nzfs unmount pool/torrent";
    // Root with no shell named runs bash; the sudo item goes in trimmed.
    const made = await save(t, ctx(), { title: "Stop torrents", host: "nas", command: script, as_root: true, sudo_item: " Storage sudo " });
    assert.equal(made.out.status, "waiting_for_owner");
    const e = t.hub.store.get(made.out.id)!;
    assert.deepEqual([e.fields.shell, e.fields.as_root, e.fields.sudo_item, e.fields.command, e.fields.approved_at], ["bash", true, "Storage sudo", script, undefined]);
    // A change that names neither keeps both, and the shell; as_root false takes both away.
    await save(t, ctx(), { id: made.out.id, title: "Stop torrents now", host: "nas", command: script });
    const kept = t.hub.store.get(made.out.id)!;
    assert.deepEqual([kept.fields.shell, kept.fields.as_root, kept.fields.sudo_item], ["bash", true, "Storage sudo"]);
    await save(t, ctx(), { id: made.out.id, title: "Stop torrents", host: "nas", command: script, as_root: false });
    const plain = t.hub.store.get(made.out.id)!;
    assert.deepEqual([plain.fields.as_root, plain.fields.sudo_item], [undefined, undefined]);
    // Windows, and the default shell named, are refused with the shared words.
    const win = await save(t, chatCtx(t, "Make a button for that"), { title: "Admin", host: "desk-pc", command: "Get-Date", as_root: true });
    assert.match(win.out.error, /Run as root is for Linux and Mac machines\. On Windows/);
    const dflt = await save(t, chatCtx(t, "Make a button for that"), { title: "Who", host: "nas", shell: "default", command: "id -u", as_root: true });
    assert.match(dflt.out.error, /Choose one of them as the shell/);
    // The tool tells the model to carry the whole script.
    const tool = availableTools(t.hub.cfg).find((x) => x.name === "save_instant_action")!;
    assert.match(tool.description, /whole script/);
    assert.match(tool.description, /never a script or file on the machine/);
  } finally { done(t); }
});

test("instant actions from the assistant: a change to an approved one takes the approval away; naming the same command keeps it", async () => {
  const t = setup();
  try {
    const id = crypto.randomUUID();
    const approve = () => t.api(`/instant-actions/${id}/approve`, { method: "POST", json: { create: true, fields: { title: "Restart nginx", host: "nas", shell: "default", command: "sudo systemctl restart nginx", timeout_s: 600 } } });
    assert.equal((await approve()).status, 200);
    // A new title only: the command, machine, shell and time limit are as the owner saved them.
    const title = await save(t, chatCtx(t, "Rename the nginx button to Nginx"), { id, title: "Nginx", host: "nas", command: "sudo systemctl restart nginx" });
    assert.equal(title.out.status, "waiting_for_owner");
    assert.match(title.out.instruction, /stays saved to run/);
    assert.ok(t.hub.store.get(id)!.fields.approved_at);
    assert.equal(t.hub.store.get(id)!.fields.source, "assistant");
    // A new command: the approval goes, and the run says why.
    const changed = await save(t, chatCtx(t, "Make the nginx button reload instead"), { id, title: "Reload nginx", host: "nas", command: "sudo systemctl reload nginx" });
    assert.match(changed.out.instruction, /Not saved to run/);
    assert.equal(t.hub.store.get(id)!.fields.approved_at, undefined);
    const r = await t.api(`/instant-actions/${id}/run`, { method: "POST", json: {} });
    assert.deepEqual([r.status, ((await r.json()) as { reason: string }).reason], [409, "changed"]);
    // A deleted one is not changed.
    await t.api(`/entities/${id}`, { method: "DELETE" });
    const gone = await save(t, chatCtx(t, "Change the nginx button"), { id, ...RESTART });
    assert.match(gone.out.error, /deleted/);
  } finally { done(t); }
});

test("instant actions from the assistant: never through update_item or create_item; deleted only when asked; read like other items", async () => {
  const t = setup();
  try {
    const first = await save(t, chatCtx(t, "Make a button that restarts nginx"), RESTART);
    const id = first.out.id as string;
    const api = toolApi(t);
    const upd = await runTool(api, { name: "update_item", arguments: { id, fields: { command: "sudo reboot" } } }, chatCtx(t, "change the button to reboot"));
    assert.match(JSON.parse(upd.text).error, /changed with save_instant_action/);
    assert.equal(t.hub.store.get(id)!.fields.command, "sudo systemctl restart nginx");
    const made = await runTool(api, { name: "create_item", arguments: { kind: "instant_action", fields: { title: "x", host: "nas", command: "uptime" } } }, chatCtx(t, "make a button"));
    assert.match(JSON.parse(made.text).error, /an instant action is made with save_instant_action/);
    // Reads: list_items and get_item.
    const list = JSON.parse((await runTool(api, { name: "list_items", arguments: { kind: "instant_action" } }, ctxFor(t))).text) as { id: string; title: string }[];
    assert.deepEqual(list.map((x) => [x.id, x.title]), [[id, "Restart nginx"]]);
    const one = JSON.parse((await runTool(api, { name: "get_item", arguments: { id } }, ctxFor(t))).text) as { item_kind: string; command: string };
    assert.deepEqual([one.item_kind, one.command], ["instant_action", "sudo systemctl restart nginx"]);
    // ops_status: title, machine, whether saved to run, the last run's state; no output.
    const ops = JSON.parse((await runTool(api, { name: "ops_status", arguments: {} }, ctxFor(t))).text) as { instant_actions?: unknown[] };
    assert.deepEqual(ops.instant_actions, [{ id, title: "Restart nginx", host: "nas", approved: false, last_run: null }]);
    // Delete: not unasked, and yes when asked.
    const unasked = await runTool(api, { name: "delete_item", arguments: { id } }, chatCtx(t, "thanks, that's all"));
    assert.match(JSON.parse(unasked.text).error, /does not ask to delete this instant action/);
    assert.equal(t.hub.store.get(id)!.deleted_at, null);
    const asked = await runTool(api, { name: "delete_item", arguments: { id } }, chatCtx(t, "Delete the nginx button"));
    assert.ok(asked.ok, asked.text);
    assert.ok(t.hub.store.get(id)!.deleted_at);
  } finally { done(t); }
});
