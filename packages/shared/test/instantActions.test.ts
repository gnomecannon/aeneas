import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FieldsByKind, INSTANT_APPROVAL_FIELDS, INSTANT_COLORS, INSTANT_HUB_FIELDS, INSTANT_ICONS, INSTANT_LIMITS, INSTANT_SHELLS, INSTANT_TEXTS,
  InstantActionFields, InstantApproveBody, Kind, instantApproved, instantClearsApproval, instantCommandProblem, instantDurationWords, instantElapsed,
  instantIssueMessage, instantOwnFields, instantResultLine, instantRootLine, instantRootOffered, instantRootProblem, instantShellAllowed, instantShellLabel,
  instantShellsFor, instantTextIssue, readInstantAction, type InstantRunLike,
} from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cases EACore's InstantActionsTests reads too. */
interface Cases {
  results: { name: string; run: InstantRunLike | null; timeout_s?: number; line: string }[];
  durations: { seconds: number; words: string }[];
  elapsed: { ms: number; text: string }[];
  texts: { name: string; text: string; lines: boolean; secrets: boolean; issue: null | "control" | "invisible" | "secret"; char?: string; looks_like?: string }[];
  roots: { name: string; action: Record<string, unknown>; line: string | null }[];
  root_problems: { shell: string; os: string; problem: string | null }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(here, "instant-action-cases.json"), "utf8")) as Cases;

const good = { title: "Restart nginx", host: "nas", command: "sudo systemctl restart nginx" };
const parse = (f: Record<string, unknown>) => InstantActionFields.safeParse(f);
const refused = (f: Record<string, unknown>) => {
  const r = parse(f);
  assert.equal(r.success, false, JSON.stringify(f).slice(0, 200));
  return r.error!.issues.map((i) => i.message).join(" | ");
};
// Secrets that look real are put together here, so no file in the repository holds one whole.
const fake = {
  key: ["-----BEGIN OPENSSH ", "PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH ", "PRIVATE KEY-----"].join(""),
  rsa: "-----BEGIN RSA " + "PRIVATE KEY-----",
  aws: "AKIA" + "ABCDEFGHIJKLMNOP",
  openai: "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0k1L2",
  anthropic: "sk-" + "ant-api03-" + "Zz9Yy8Xx7Ww6Vv5Uu4Tt3",
  github: "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
  githubPat: "github" + "_pat_" + "11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz",
  slack: "xo" + "xb-" + "1234567890-abcdefghij",
  bearer: "Bea" + "rer " + "eyJhbGciOiJIUzI1NiJ9.e30.abcdefghij",
};

test("instant action: a kind of its own, with the fields the contract names", () => {
  assert.ok(Kind.options.includes("instant_action"));
  assert.equal(FieldsByKind.instant_action, InstantActionFields);
  const r = parse(good);
  assert.ok(r.success);
  // The defaults: the machine's own shell, ten minutes, the bolt in the accent color, written by the owner.
  assert.deepEqual(r.data, { ...good, shell: "default", timeout_s: 600, icon: "bolt", color: "accent", source: "owner" });
  const contract = fs.readFileSync(path.join(here, "../CONTRACT.md"), "utf8");
  assert.ok(contract.includes("### instant_action"), "section 2 has the kind");
  for (const list of [INSTANT_SHELLS, INSTANT_ICONS, INSTANT_COLORS]) {
    assert.ok(contract.includes(`\`${list.join(" | ")}\``), `the contract lists ${list.join(", ")}`);
  }
  for (const v of [...INSTANT_HUB_FIELDS, ...INSTANT_APPROVAL_FIELDS]) assert.ok(contract.includes(`\`${v}\``), `the contract names ${v}`);
});

test("instant action: the machine name is trimmed and lowercased, and the title trimmed", () => {
  const r = parse({ ...good, host: "  NAS ", title: "  Restart nginx  " });
  assert.ok(r.success);
  assert.equal(r.data.host, "nas");
  assert.equal(r.data.title, "Restart nginx");
  refused({ ...good, host: "my nas" });
  refused({ ...good, host: "   " });
  refused({ ...good, host: "n".repeat(INSTANT_LIMITS.host + 1) });
  assert.ok(parse({ ...good, host: "n".repeat(INSTANT_LIMITS.host) }).success);
});

test("instant action: lengths and ranges", () => {
  assert.ok(parse({ ...good, title: "t".repeat(60) }).success);
  refused({ ...good, title: "t".repeat(61) });
  refused({ ...good, title: "" });
  refused({ ...good, title: "   " });
  assert.ok(parse({ ...good, command: "x".repeat(16_000) }).success);
  refused({ ...good, command: "x".repeat(16_001) });
  refused({ ...good, command: "" });
  assert.match(refused({ ...good, command: " \n\t " }), /The command is empty\./);
  assert.ok(parse({ ...good, rollback: "r".repeat(2_000) }).success);
  refused({ ...good, rollback: "r".repeat(2_001) });
  assert.ok(parse({ ...good, rollback: "" }).success, "an empty rollback is none");
  for (const t of [5, 600, 3600]) assert.ok(parse({ ...good, timeout_s: t }).success, String(t));
  for (const t of [4, 3601, 60.5, "600", 0, -1]) refused({ ...good, timeout_s: t });
  for (const s of INSTANT_SHELLS) assert.ok(parse({ ...good, shell: s }).success);
  for (const s of ["zsh", "powershell", "cmd", ""]) refused({ ...good, shell: s });
  for (const i of INSTANT_ICONS) assert.ok(parse({ ...good, icon: i }).success);
  refused({ ...good, icon: "rocket" });
  for (const c of INSTANT_COLORS) assert.ok(parse({ ...good, color: c }).success);
  refused({ ...good, color: "#ff0000" });
  refused({ ...good, source: "device" });
  assert.ok(parse({ ...good, source: "assistant", source_session: "s-1" }).success);
  refused({ ...good, source_session: "s".repeat(201) });
  for (const k of ["title", "host", "command"]) {
    const f: Record<string, unknown> = { ...good };
    delete f[k];
    refused(f);
  }
});

test("instant action: the hub's display copies read as the contract says", () => {
  const f = {
    ...good, approved_at: "2026-12-05T10:00:00.000Z", approved_on: "Robin's iPhone", risk: "medium", reads_only: false,
    last_run: { id: "r1", at: "2026-12-05T10:01:00.000Z", state: "done", exit_code: 0, ms: 2100 },
  };
  assert.ok(parse(f).success);
  assert.ok(parse({ ...f, last_run: { id: "r1", at: "2026-12-05T10:01:00.000Z", state: "interrupted", exit_code: null, timed_out: true, local: true } }).success);
  refused({ ...f, risk: "extreme" });
  refused({ ...f, last_run: { ...f.last_run, state: "queued" } });
  refused({ ...f, last_run: { ...f.last_run, exit_code: undefined } });
  refused({ ...f, last_run: { ...f.last_run, output: undefined, ms: -1 } });
  // The entity never carries output: zod drops what it does not know.
  const r = parse({ ...f, last_run: { ...f.last_run, output: "secret stuff" } });
  assert.ok(r.success);
  assert.equal("output" in (r.data.last_run as object), false);
});

test("instant action: a patch is checked field by field, as the hub checks one", () => {
  const partial = InstantActionFields.partial();
  assert.ok(partial.safeParse({ title: "New name" }).success);
  assert.equal(partial.safeParse({ command: "echo \u202E" }).success, false);
  assert.equal(partial.safeParse({ host: "two words" }).success, false);
});

for (const c of cases.texts) {
  test(`instant action text: ${c.name}`, () => {
    const issue = instantTextIssue(c.text, { lines: c.lines, secrets: c.secrets });
    if (c.issue === null) { assert.equal(issue, null); return; }
    assert.ok(issue, "refused");
    assert.equal(issue!.kind, c.issue);
    if (c.char) assert.equal((issue as { char: string }).char, c.char);
    if (c.looks_like) assert.equal((issue as { looks_like: string }).looks_like, c.looks_like);
  });
}

test("instant action: control characters, bidirectional and zero-width ones are refused in every text field", () => {
  for (const ch of ["\u0000", "\u0007", "\r", "\u001b", "\u007f", "\u0085", "\u009b"]) {
    assert.match(refused({ ...good, command: `echo ${ch}x` }), /control character/);
    assert.match(refused({ ...good, rollback: `echo ${ch}x` }), /control character/);
    assert.match(refused({ ...good, title: `Re${ch}start` }), /control character/);
  }
  for (const ch of ["\u200B", "\u200C", "\u200D", "\u200E", "\u200F", "\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069", "\uFEFF", "\u061C"]) {
    const code = `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    assert.ok(refused({ ...good, command: `rm -rf /tmp/x ${ch}#` }).includes(code), code);
    assert.ok(refused({ ...good, rollback: `x${ch}` }).includes(code), code);
    assert.ok(refused({ ...good, title: `x${ch}y` }).includes(code), code);
    refused({ ...good, host: `n${ch}as` });
  }
  // A title and a machine name are trimmed first, and JavaScript's trim takes a byte order mark at either end too.
  assert.equal(parse({ ...good, title: "\ufeffRestart nginx" }).data?.title, "Restart nginx");
  // Line breaks and tabs belong in a script, not in a title or a machine name.
  assert.ok(parse({ ...good, command: "a\n\tb", rollback: "c\n\td" }).success);
  assert.match(refused({ ...good, title: "a\nb" }), /Keep it to one line/);
  refused({ ...good, host: "n\tas" });
  // Characters that are only unusual stay: accents, other scripts, emoji, a non-breaking space.
  assert.ok(parse({ ...good, title: "Caf\u00E9 \u2615 \u30EA\u30BB\u30C3\u30C8", command: "echo 'na\u00EFve\u00A0text' \u{1F680}" }).success);
});

test("instant action: a secret typed in is refused, a secret by name is how it goes in", () => {
  const expect: [string, string][] = [
    [fake.key, "a private key"], [fake.rsa, "a private key"], [fake.aws, "an AWS access key"], [fake.openai, "an API key"],
    [fake.anthropic, "an API key"], [fake.github, "a GitHub token"], [fake.githubPat, "a GitHub token"], [fake.slack, "a Slack token"],
    [fake.bearer, "a bearer token"], [fake.bearer.toLowerCase(), "a bearer token"],
  ];
  for (const [secret, looks] of expect) {
    const command = `curl -s -H 'X: ${secret}' http://server.lan/api`;
    assert.deepEqual(instantTextIssue(command, { lines: true, secrets: true }), { kind: "secret", looks_like: looks }, looks);
    const msg = refused({ ...good, command });
    assert.ok(msg.includes(`looks like ${looks}`) && msg.includes("{{secret:Name}}"), msg);
    refused({ ...good, rollback: command });
    // A title or a machine name is not checked for secrets (a title is too short to hold most, and is no command).
    assert.equal(instantTextIssue(secret.split("\n")[0].slice(0, 60), { lines: false, secrets: false }), null);
  }
  for (const ok of [
    "curl -H 'Authorization: Bearer {{secret:Router/token}}' http://router.lan/api/reboot",
    "PGPASSWORD={{secret:Database/password}} psql -h server -c 'select 1'",
    "echo {{ secret:Tech/Alarm panel }} | sudo -S true",
    "curl -H \"Authorization: Bearer $(cat /etc/aeneas/token)\" http://server.lan",
    "grep -c Bearer /var/log/nginx/access.log",
    "grep 'Bearer token-refresh-handler-service' app.log",
    "curl -H \"Authorization: Bearer $API_TOKEN_FOR_THE_ROUTER_2\" http://router.lan",
    "xoxo-sent-with-love-and-hugs",
    "pip install sk-learn-something-useful",
    "ssh-keygen -t ed25519-sk -f ~/.ssh/id_sk",
    "sk-short-name",
    "ls ~/.ssh && cat ~/.ssh/id_ed25519.pub",
  ]) assert.ok(parse({ ...good, command: ok }).success, ok);
  // A name in braces holding what looks like a key is still a name: the hub reads the value from the password manager.
  assert.ok(parse({ ...good, command: `echo {{secret:${fake.aws}}}` }).success);
});

test("instant action: the editor's own check says what the hub would", () => {
  assert.equal(instantCommandProblem("uptime"), null);
  assert.equal(instantCommandProblem("  "), "The command is empty.");
  assert.equal(instantCommandProblem("x".repeat(16_001)), "The command is longer than 16,000 characters.");
  assert.equal(instantCommandProblem("echo \u202E"), "The command has a character that does not show (U+202E) and can hide what it says. Take it out.");
  assert.equal(instantCommandProblem("echo \u0007"), "The command has a control character (U+0007). Only line breaks and tabs may be in it.");
  assert.equal(instantCommandProblem(`echo ${fake.aws}`), "The command holds what looks like an AWS access key. Keep it in your password manager and write {{secret:Name}} in its place.");
  assert.equal(instantIssueMessage("title", { kind: "control", char: "U+000A" }), "The title has a line break or control character (U+000A). Keep it to one line.");
  // The hub refuses with the same words.
  assert.match(refused({ ...good, command: "echo \u202E" }), /^The command has a character that does not show \(U\+202E\)/);
});

for (const c of cases.results) {
  test(`instant result line: ${c.name}`, () => {
    assert.equal(instantResultLine(c.run, c.timeout_s), c.line);
  });
}

test("instant action: time limits and run times in words", () => {
  for (const c of cases.durations) assert.equal(instantDurationWords(c.seconds), c.words, String(c.seconds));
  for (const c of cases.elapsed) assert.equal(instantElapsed(c.ms), c.text, String(c.ms));
});

test("instant action: shells by the machine's OS", () => {
  assert.deepEqual([...instantShellsFor("linux")], ["default", "bash", "python"]);
  assert.deepEqual([...instantShellsFor("macos")], ["default", "bash", "python"]);
  assert.deepEqual([...instantShellsFor("windows")], ["default", "python"]);
  assert.deepEqual([...instantShellsFor("freebsd")], []);
  assert.deepEqual([...instantShellsFor(undefined)], []);
  assert.deepEqual([...instantShellsFor("constructor")], [], "no object key passes for an OS");
  assert.equal(instantShellAllowed("bash", "windows"), false);
  assert.equal(instantShellAllowed("python", "windows"), true);
  assert.equal(instantShellAllowed("default", "linux"), true);
  assert.equal(instantShellAllowed("zsh", "linux"), false);
  assert.equal(instantShellLabel("default", "windows"), "PowerShell");
  assert.equal(instantShellLabel("default", "linux"), "Default shell");
  assert.equal(instantShellLabel("default", "macos"), "Default shell");
  assert.equal(instantShellLabel("bash", "linux"), "Bash");
  assert.equal(instantShellLabel("python", "windows"), "Python");
});

test("instant action: which changes take the approval away", () => {
  const stored = { ...good, shell: "default", timeout_s: 600, title: "Restart nginx", approved_at: "2026-12-05T10:00:00.000Z" };
  assert.deepEqual([...INSTANT_APPROVAL_FIELDS], ["host", "shell", "command", "timeout_s", "as_root", "sudo_item"]);
  assert.equal(instantClearsApproval(stored, { title: "Restart the web server", icon: "restart", color: "danger", rollback: "start it" }), false);
  assert.equal(instantClearsApproval(stored, { command: "sudo systemctl restart nginx" }), false, "the same command");
  assert.equal(instantClearsApproval(stored, { host: " NAS " }), false, "the same machine as the hub stores it");
  assert.equal(instantClearsApproval({ ...good }, { shell: "default", timeout_s: 600 }), false, "the defaults it already had");
  assert.equal(instantClearsApproval(stored, { command: "sudo systemctl reload nginx" }), true);
  assert.equal(instantClearsApproval(stored, { host: "server" }), true);
  assert.equal(instantClearsApproval(stored, { shell: "bash" }), true);
  assert.equal(instantClearsApproval(stored, { timeout_s: 60 }), true);
  // Running as root, and which password sudo gets, are part of what the owner approved.
  assert.equal(instantClearsApproval(stored, { as_root: false }), false, "not as root, as it was");
  assert.equal(instantClearsApproval(stored, { as_root: true }), true);
  const root = { ...stored, shell: "bash", as_root: true, sudo_item: "Storage sudo" };
  assert.equal(instantClearsApproval(root, { sudo_item: " Storage sudo " }), false, "the same item as the hub stores it");
  assert.equal(instantClearsApproval(root, { sudo_item: "Other sudo" }), true);
  assert.equal(instantClearsApproval(root, { sudo_item: "" }), true);
  assert.equal(instantClearsApproval(root, { as_root: false }), true);
});

test("instant action: running as root", () => {
  // Every client words it the same (EACore reads the same cases).
  for (const c of cases.roots) assert.equal(instantRootLine(c.action), c.line, c.name);
  for (const c of cases.root_problems) assert.equal(instantRootProblem(c.shell, c.os), c.problem, `${c.shell} on ${c.os}`);
  assert.equal(instantRootOffered("linux"), true);
  assert.equal(instantRootOffered("macos"), true);
  assert.equal(instantRootOffered("windows"), false);
  // The fields: off unless said, the item trimmed, one line, never a password typed in.
  const off = parse({ ...good });
  assert.ok(off.success);
  assert.equal(off.data.as_root, undefined, "absent unless said, so actions written before it stay as they were");
  assert.equal(readInstantAction({ ...good })?.as_root, false);
  const on = parse({ ...good, shell: "bash", as_root: true, sudo_item: "  Storage sudo  " });
  assert.ok(on.success);
  assert.equal(on.data.sudo_item, "Storage sudo");
  assert.match(refused({ ...good, as_root: "yes" }), /boolean/i);
  assert.match(refused({ ...good, as_root: true, sudo_item: "Storage\nsudo" }), /one line/);
  assert.match(refused({ ...good, as_root: true, sudo_item: "x".repeat(INSTANT_LIMITS.sudoItem + 1) }), /200/);
  // An item name is read only while the action runs as root.
  assert.equal(readInstantAction({ ...good, as_root: true, sudo_item: "Storage sudo" })?.sudo_item, "Storage sudo");
  assert.equal(readInstantAction({ ...good, as_root: false, sudo_item: "Storage sudo" })?.sudo_item, undefined);
  assert.equal(readInstantAction({ ...good, as_root: "yes" })?.as_root, false);
});

test("instant action: the hub's fields are left out of what a device or the assistant writes", () => {
  const f = { ...good, approved_at: "x", approved_on: "y", risk: "low", reads_only: true, last_run: {}, source: "assistant" };
  assert.deepEqual(instantOwnFields(f), { ...good, source: "assistant" });
  assert.equal(instantApproved(f), true);
  assert.equal(instantApproved({ ...good }), false);
  assert.equal(instantApproved({ ...good, approved_at: "" }), false);
});

test("instant action: the approve body carries exactly what the owner saw", () => {
  const ok = InstantApproveBody.safeParse({ fields: { ...good, shell: "bash", timeout_s: 30, rollback: "x", icon: "power", color: "danger" }, create: true });
  assert.ok(ok.success);
  assert.deepEqual(Object.keys(ok.data.fields).sort(), ["color", "command", "host", "icon", "rollback", "shell", "timeout_s", "title"]);
  const root = InstantApproveBody.safeParse({ fields: { ...good, shell: "bash", as_root: true, sudo_item: "Storage sudo" } });
  assert.ok(root.success);
  assert.equal(root.data.fields.sudo_item, "Storage sudo");
  // Display copies sent along are not part of it.
  const extra = InstantApproveBody.safeParse({ fields: { ...good, approved_at: "2026-12-05T10:00:00.000Z", risk: "low" } });
  assert.ok(extra.success);
  assert.equal("approved_at" in extra.data.fields, false);
  assert.equal(InstantApproveBody.safeParse({ fields: { ...good }, create: false }).success, false);
  assert.equal(InstantApproveBody.safeParse({ fields: { ...good, command: "echo \u202E" } }).success, false);
});

test("instant action: an item reads with its defaults, and a damaged field does not lose the button", () => {
  const a = readInstantAction({ ...good, host: "NAS", last_run: { id: "r", at: "2026-12-05T10:00:00.000Z", state: "someday", exit_code: 0 }, icon: "rocket", timeout_s: 99999 });
  assert.deepEqual(a, { ...good, shell: "default", timeout_s: 600, as_root: false, icon: "bolt", color: "accent", source: "owner" });
  assert.equal(readInstantAction({ title: "x", host: "nas" }), null);
  assert.equal(readInstantAction(null), null);
  const b = readInstantAction({ ...good, shell: "python", timeout_s: 30, rollback: "undo", source: "assistant", source_session: "s1", approved_at: "2026-12-05T10:00:00.000Z", approved_on: "Robin's Mac", risk: "high", reads_only: false });
  assert.equal(b?.shell, "python");
  assert.equal(b?.timeout_s, 30);
  assert.equal(b?.risk, "high");
  assert.equal(b?.source, "assistant");
});

test("instant action: the words, in plain English with no dashes", () => {
  assert.equal(INSTANT_TEXTS.slideSave, "Slide up to save");
  assert.equal(INSTANT_TEXTS.saving, "Saving");
  assert.equal(INSTANT_TEXTS.slideRun, "Slide up to run");
  assert.equal(INSTANT_TEXTS.running, "Running");
  assert.equal(INSTANT_TEXTS.assistantWrote, "The assistant wrote this. Read it before you save it.");
  assert.equal(INSTANT_TEXTS.savedFromChat, "Saved. Run it from Tech, Instant actions.");
  const all = JSON.stringify(INSTANT_TEXTS) + cases.results.map((c) => c.line).join(" ") + JSON.stringify(cases);
  assert.ok(!/[\u2013\u2014]/.test(all), "no em or en dashes");
  assert.ok(!all.includes("!"), "no exclamation marks");
});
