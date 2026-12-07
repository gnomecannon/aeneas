import crypto from "node:crypto";
import {
  INSTANT_LIMITS, INSTANT_TEXTS, InstantApproveBody, instantClearsApproval, instantRootProblem, instantShellAllowed, instantShellLabel, instantShellsFor, nowIso, readInstantAction,
  type Entity, type InstantHost, type InstantLastRun, type InstantNeedsApproval, type InstantRun, type InstantRunState, type InstantShell,
} from "@everythingapp/shared";
import type { Hub } from "./hub.js";
import { StoreError } from "./store.js";
import { findHost, isReadOnly, nonInteractive, redactValues, type ActionRow, type Host, type HostOs, type Prepared, type SecretQuote } from "./ai/hosts.js";
import { quoteFor, secretValue } from "./secrets.js";
import { detectDestructive } from "./preflight.js";
import { errCode } from "./logsafe.js";

/**
 * Instant actions (CONTRACT.md, Tech: instant actions; module homelab): a button that runs one command the owner saved
 * on one of their machines, after a slide.
 *
 * The approval is the hub's alone. An action's fields sync to every device and the assistant may write them, so none
 * of them decides whether it runs: `instant_approvals` keeps a digest of the exact command, the machine as Machines
 * has it, the shell and the time limit, recorded only by the owner's slide (POST /instant-actions/:id/approve). A run
 * goes ahead only while the action's fields and its machine still hash to that digest. Every write of an action, by
 * any route, sync included, is checked the same way (heal): an approval that no longer matches is taken away, and the
 * display copies on the action (approved_at, approved_on, risk, reads_only, last_run) are put back as the hub has
 * them, so a forged copy never lasts.
 *
 * A run is an approved command of the assistant's kind (HostActions.runApproved): a row of ai_actions in chats.sqlite
 * (its output, under command output retention, and nowhere else), and a change journal entry written before it runs.
 */

export const INSTANT_DIGEST_TAG = "aeneas-instant-action/1";

/**
 * sha256 of what the owner approved: the action, its machine's identity now, its shell, command and time limit, and
 * for one that runs as root, that and its sudo password item (added at the end, so an action that does not run as
 * root keeps the digest it had before running as root was possible).
 */
export function instantDigest(id: string, host: Host, shell: string, command: string, timeoutS: number, root?: { sudoItem: string }): string {
  const parts: unknown[] = [INSTANT_DIGEST_TAG, id, host.name, host.target, host.os, host.local, shell, command, timeoutS];
  if (root) parts.push("root", root.sudoItem);
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** A stored action's shell and time limit, defaults filled in, the way the approve route records them. */
const shellOf = (f: Record<string, unknown>): InstantShell => (f.shell === "bash" || f.shell === "python" ? f.shell : "default");
const timeoutOf = (f: Record<string, unknown>): number => (typeof f.timeout_s === "number" ? f.timeout_s : INSTANT_LIMITS.timeoutDefault);
const commandOf = (f: Record<string, unknown>): string => (typeof f.command === "string" ? f.command : "");
/** Runs as root, and with which sudo password item ("" for none), as stored; undefined when it does not run as root. */
const rootOf = (f: Record<string, unknown>): { sudoItem: string } | undefined => (f.as_root === true ? { sudoItem: typeof f.sudo_item === "string" ? f.sudo_item.trim() : "" } : undefined);

/** The first line of an instant action's standard input, before its script; anything before it is not the script. */
export const INSTANT_MARK = "#aeneas-action";

/**
 * Blank lines after the sudo password. A wrong password has sudo read a line for each further try (3 by default); these
 * are what it reads, so no line of the script is ever tried as a password (and sent on to a directory server that
 * checks passwords). The readers skip them, and the password too when sudo asked none and left it there.
 */
export const INSTANT_SUDO_PAD = "\n".repeat(5);

/**
 * What runs on the machine for a bash script sent on standard input: it reads all of it, skips every line before the
 * first mark line, and runs the script with standard input from /dev/null, so neither the script nor a secret in it is
 * ever on a command line or in a file. No mark runs nothing (exit 125). Written for bash 3.2, the Mac's.
 */
export const INSTANT_BASH_READER = [
  "s=$(cat; printf x); s=${s%x}",
  `m='${INSTANT_MARK}`,
  "'",
  "case $s in",
  `  "$m"*) s=\${s#"$m"} ;;`,
  `  *$'\\n'"$m"*) s=\${s#*$'\\n'"$m"} ;;`,
  "  *) echo 'The script did not arrive.' >&2; exit 125 ;;",
  "esac",
  "unset m",
  'eval "$s" </dev/null',
].join("\n");

/** INSTANT_BASH_READER for a Python script: read as UTF-8, run as __main__, standard input /dev/null (exit 125 without the mark). */
export const INSTANT_PYTHON_READER = [
  "import os, sys",
  "s = sys.stdin.buffer.read().decode('utf-8')",
  `m = '${INSTANT_MARK}\\n'`,
  "if s.startswith(m): s = s[len(m):]",
  "elif '\\n' + m in s: s = s.split('\\n' + m, 1)[1]",
  "else: sys.stderr.write('The script did not arrive.\\n'); sys.exit(125)",
  "d = os.open(os.devnull, os.O_RDONLY); os.dup2(d, 0); os.close(d); sys.stdin = open(os.devnull)",
  "exec(compile(s, 'instant action', 'exec'), {'__name__': '__main__'})",
].join("\n");

/**
 * How an action's command runs on a machine of `os`: how its secrets are quoted, and what it becomes once they are
 * filled in. Built at run time and never stored. `default` is the command as it is (commandArgv then gives it sudo -n,
 * SSH, a local login shell or PowerShell, as the assistant's commands get them). On Linux and macOS, `bash` and
 * `python` send the script on standard input after INSTANT_MARK, read by INSTANT_BASH_READER or INSTANT_PYTHON_READER;
 * with `root`, that reader runs under `sudo -S -k -p ''` with the sudo password as the first line (`password`, read
 * from the password manager just before) and INSTANT_SUDO_PAD after it, or under `sudo -n` without one. `python` on Windows is pythonOnWindows.
 */
export function instantWrapper(shell: InstantShell, os: HostOs, root = false): { quote: SecretQuote; wrap: (filled: string, password?: string) => Prepared } {
  if (os === "windows" || shell === "default") {
    const quote: SecretQuote = shell === "python" ? "python" : os === "windows" ? "powershell" : "posix";
    return { quote, wrap: (s) => ({ command: shell === "python" ? pythonOnWindows(s) : s }) };
  }
  const reader = shell === "bash" ? `bash -c ${quoteFor("linux", INSTANT_BASH_READER)}` : `python3 -c ${quoteFor("linux", INSTANT_PYTHON_READER)}`;
  return {
    quote: shell === "python" ? "python" : "posix",
    wrap: (s, password) => {
      const script = `${INSTANT_MARK}\n${shell === "bash" ? nonInteractive(s) : s}`;
      if (!root) return { command: reader, input: script };
      if (password === undefined) return { command: `sudo -n ${reader}`, input: script };
      // sudo -S reads one line: a password with a line break in it would leave the rest to the script.
      if (/[\r\n]/.test(password)) throw new Error("The sudo password has a line break in it, which sudo cannot take.");
      return { command: `sudo -S -k -p '' ${reader}`, input: `${password}\n${INSTANT_SUDO_PAD}${script}`, values: [password] };
    },
  };
}

/**
 * Python on Windows: PowerShell writes the script to a UTF-8 file in the temp folder, runs it with python and removes
 * it whatever happened. The script goes in as base64, so no character in it is ever read by PowerShell.
 */
function pythonOnWindows(script: string): string {
  const b64 = Buffer.from(script, "utf8").toString("base64");
  return [
    "$code = 1",
    "$f = Join-Path ([IO.Path]::GetTempPath()) ('aeneas-' + [guid]::NewGuid().ToString('N') + '.py')",
    "try {",
    `  [IO.File]::WriteAllBytes($f, [Convert]::FromBase64String('${b64}'))`,
    "  & python $f",
    "  $code = $LASTEXITCODE",
    "} catch {",
    "  [Console]::Error.WriteLine($_.Exception.Message)",
    "} finally {",
    "  Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue",
    "}",
    "exit $code",
  ].join("\n");
}

/** The chat-database session an action's runs are kept under. */
export const instantSession = (id: string): string => `instant-${id}`;

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const OFF = "Commands on machines are off on this hub.";
/** How long a lost POST run's request_id still finds the run it started. */
const REQUEST_MEMORY_MS = 10 * 60_000;

interface ApprovalRow { action_id: string; digest: string; approved_at: string; device_id: string | null }
type Lapse = Exclude<InstantNeedsApproval, "never">;

/** A run's extras kept with its row (ActionRow.payload). */
function payloadOf(row: ActionRow): { local?: boolean; request_id?: string } {
  try { const p = JSON.parse(row.payload ?? "{}") as unknown; return p && typeof p === "object" ? p as { local?: boolean; request_id?: string } : {}; } catch { return {}; }
}

/** Equal as stored: objects (last_run) by their keys and values, whatever their order. */
function same(a: unknown, b: unknown): boolean {
  if (a === undefined || a === null) return b === undefined || b === null;
  if (typeof a !== "object" || typeof b !== "object" || b === null) return a === b;
  const canon = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)]))
    : v);
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

/** The words for a field the approve route refuses: the shared rule's own message, or one for its length or range. */
function issueWords(issue: { path: PropertyKey[]; message: string; code?: string }): string {
  if (issue.code === "custom") return issue.message;
  const field = String(issue.path[issue.path.length - 1] ?? "");
  switch (field) {
    case "title": return `The title is empty or longer than ${INSTANT_LIMITS.title} characters.`;
    case "host": return "Choose a machine.";
    case "shell": return "The shell is default, bash or python.";
    case "command": return `The command is empty or longer than ${INSTANT_LIMITS.command.toLocaleString("en-US")} characters.`;
    case "timeout_s": return `The time limit is whole seconds from ${INSTANT_LIMITS.timeoutMin} to ${INSTANT_LIMITS.timeoutMax}.`;
    case "rollback": return `The rollback is longer than ${INSTANT_LIMITS.rollback.toLocaleString("en-US")} characters.`;
    case "icon": return "That is not one of the icons.";
    case "color": return "That is not one of the colors.";
    case "fields": return "fields is required: the action as it was shown.";
    default: return issue.message;
  }
}

export class InstantActions {
  /** How long POST run holds its answer for the run to end before it answers 202 (15 seconds; tests shorten it). */
  holdMs = 15_000;
  /** Runs going now, by action: one at a time. */
  private running = new Map<string, { runId: string; done: Promise<void> }>();
  /** Actions being healed now: the heal's own write sets off the after-write hook, which has nothing left to do. */
  private healing = new Set<string>();

  constructor(private readonly hubOf: () => Hub) {}

  private get hub(): Hub { return this.hubOf(); }

  /** Heal every write of an action, by any route, sync included. */
  install(): void {
    this.hub.store.afterWrite((e, prev) => {
      if (e.kind !== "instant_action" || this.healing.has(e.id)) return;
      this.heal(e.id, prev);
    });
  }

  private assertOn(): void {
    if (!this.hub.cfg.hostActions) throw new StoreError(409, OFF);
  }

  /** The owner's machines an action may run on: Machines and the hub's own, never a computer of someone they help. */
  private machines(): Host[] {
    return this.hub.ai.hosts.hosts().filter((h) => !h.helper);
  }

  private machine(name: unknown): Host | null {
    return typeof name === "string" && name.trim() ? findHost(this.machines(), name) : null;
  }

  /** GET /instant-actions/hosts */
  hosts(): InstantHost[] {
    this.assertOn();
    return this.machines().map((h) => ({ name: h.name, os: h.os, local: h.local, via: h.via, shells: [...instantShellsFor(h.os)] }));
  }

  private approval(id: string): ApprovalRow | undefined {
    return this.hub.db.prepare("SELECT * FROM instant_approvals WHERE action_id = ?").get(id) as ApprovalRow | undefined;
  }

  private lapsedReason(id: string): Lapse | null {
    const r = this.hub.db.prepare("SELECT reason FROM instant_lapsed WHERE action_id = ?").get(id) as { reason: string } | undefined;
    return r?.reason === "changed" || r?.reason === "machine_changed" ? r.reason : null;
  }

  /** The approval no longer matches: its row goes, and why is kept so a refused run can say so. */
  private lapse(id: string, reason: Lapse): void {
    this.hub.db.transaction(() => {
      this.hub.db.prepare("DELETE FROM instant_approvals WHERE action_id = ?").run(id);
      this.hub.db.prepare("INSERT INTO instant_lapsed (action_id, reason, at) VALUES (?, ?, ?) ON CONFLICT(action_id) DO UPDATE SET reason = excluded.reason, at = excluded.at").run(id, reason, nowIso());
    })();
  }

  /** The digest of an action's fields as stored, with its machine as Machines resolves it now; null when it has none. */
  private digestOf(id: string, f: Record<string, unknown>, host: Host | null): string | null {
    const shell = shellOf(f);
    const root = rootOf(f);
    if (!host || !instantShellAllowed(shell, host.os) || (root && instantRootProblem(shell, host.os))) return null;
    return instantDigest(id, host, shell, commandOf(f), timeoutOf(f), root);
  }

  /**
   * Only reads: shell default or bash, and every part of the command read-only by the assistant's rules for the
   * machine's OS. Never Python (a script can do anything), never with a secret (a command naming one always waits) and
   * never as root (root reads what no one else may).
   */
  private readsOnly(f: Record<string, unknown>, host: Host | null): boolean {
    const shell = shellOf(f);
    const command = commandOf(f);
    return !!host && shell !== "python" && !rootOf(f) && instantShellAllowed(shell, host.os) && !/\{\{\s*secret:/i.test(command) && isReadOnly(command, host.os);
  }

  private deviceName(deviceId: string | null): string | undefined {
    if (!deviceId) return undefined;
    const name = this.hub.store.get(deviceId)?.fields.name;
    return typeof name === "string" && name.trim() ? name.trim().slice(0, INSTANT_LIMITS.device) : undefined;
  }

  private rows(id: string, limit: number): ActionRow[] {
    return this.hub.chatDb.prepare("SELECT * FROM ai_actions WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(instantSession(id), limit) as ActionRow[];
  }

  /** The newest run as the action's display copy: never its output. */
  private lastRun(id: string): InstantLastRun | undefined {
    const row = this.rows(id, 1)[0];
    if (!row) return undefined;
    const run = this.toRun(row, id, false);
    return {
      id: run.id, at: run.started_at, state: run.state, exit_code: run.exit_code,
      ...(typeof run.ms === "number" ? { ms: run.ms } : {}), ...(run.timed_out ? { timed_out: true } : {}), ...(run.local ? { local: true } : {}),
    };
  }

  /**
   * Put an action right after it was written (`prev`, the after-write hook) or checked (none: its machine may have
   * changed, PUT /machines, a start). The approval stands only while the digest of its fields and its machine now
   * equals the recorded one; else its row goes, as `changed` when this write changed what was approved, and
   * `machine_changed` otherwise. Then the display copies are worked out and patched only where they differ from what
   * is stored, so a heal never sets off another. Returns the action as it is now.
   */
  heal(id: string, prev?: Entity | null): Entity | null {
    const store = this.hub.store;
    const e = store.get(id);
    if (!e || e.kind !== "instant_action") return null;
    this.healing.add(id);
    try {
      const f = e.fields;
      const host = this.machine(f.host);
      let row = this.approval(id);
      if (row && this.digestOf(id, f, host) !== row.digest) {
        // A write that changed the command, machine name, shell or time limit (or made the action) changed what was
        // approved; anything else that no longer matches is its machine, changed in Machines since.
        const wrote = prev !== undefined;
        this.lapse(id, wrote && (!prev || instantClearsApproval(prev.fields, f)) ? "changed" : "machine_changed");
        row = undefined;
      }
      const reads = this.readsOnly(f, host);
      const want: Record<string, unknown> = {
        approved_at: row?.approved_at,
        approved_on: row ? this.deviceName(row.device_id) : undefined,
        risk: detectDestructive(commandOf(f)) ? "high" : reads ? "low" : "medium",
        reads_only: reads,
        last_run: this.lastRun(id),
      };
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(want)) if (!same(f[k], v)) patch[k] = v === undefined ? null : v;
      return Object.keys(patch).length ? store.patch(id, patch) : e;
    } finally {
      this.healing.delete(id);
    }
  }

  /** heal, never throwing: for the bookkeeping around a run. */
  private healQuietly(id: string): void {
    try { this.heal(id); } catch (e) { console.error(`[instant] could not put ${id.slice(0, 8)} right: ${errCode(e)}`); }
  }

  /**
   * Every action again (PUT /machines: an approval whose machine changed or is gone is taken away). Returns how many
   * approvals went.
   */
  recheck(): number {
    let gone = 0;
    for (const e of this.hub.store.list({ kind: "instant_action", includeDeleted: true, limit: 1_000_000 })) {
      const had = !!this.approval(e.id);
      this.healQuietly(e.id);
      if (had && !this.approval(e.id)) gone++;
    }
    return gone;
  }

  /**
   * At start, after HostActions.recoverInterrupted marked the runs the last run of the hub left going interrupted:
   * each action's last_run follows, and every approval is checked against Machines as it is now (hosts.json may have
   * changed while the hub was off). Returns how many actions showed a run still going.
   */
  recover(): number {
    let n = 0;
    for (const e of this.hub.store.list({ kind: "instant_action", includeDeleted: true, limit: 1_000_000 })) {
      const was = (e.fields.last_run as { state?: unknown } | undefined)?.state === "running";
      this.healQuietly(e.id);
      if (was && (this.hub.store.get(e.id)?.fields.last_run as { state?: unknown } | undefined)?.state !== "running") n++;
    }
    return n;
  }

  /**
   * POST /instant-actions/:id/approve: the owner slid Slide up to save. Writes exactly the fields they saw and records
   * the digest of them, in one transaction; `create` makes the action when the id is new.
   */
  approve(id: string, body: unknown, deviceId?: string): Entity {
    this.assertOn();
    const parsed = InstantApproveBody.safeParse(body);
    if (!parsed.success) throw new StoreError(422, issueWords(parsed.error.issues[0] as { path: PropertyKey[]; message: string; code?: string }), parsed.error.issues);
    const f = parsed.data.fields;
    const store = this.hub.store;
    const cur = store.get(id);
    if (cur && cur.kind !== "instant_action") throw new StoreError(409, "That id is not an instant action.");
    if (cur?.deleted_at) throw new StoreError(404, "That instant action was deleted.");
    if (!cur && !parsed.data.create) throw new StoreError(404, "There is no instant action with that id.");
    // A bottom bar place names an action by its id (act_ and a UUID), so a new one gets one.
    if (!cur && !UUID.test(id)) throw new StoreError(422, "A new instant action's id is a UUID.");
    const host = this.machine(f.host);
    if (!host) {
      const helped = this.hub.ai.hosts.host(f.host)?.helper;
      throw new StoreError(422, helped ? `${f.host} is a computer you help with. An instant action runs only on your own machines.` : `${f.host} is not a machine in Machines. Add it in Tech, Machines first.`);
    }
    if (!instantShellAllowed(f.shell, host.os)) {
      throw new StoreError(422, `${instantShellLabel(f.shell, host.os)} does not run on ${host.name}. Choose ${instantShellsFor(host.os).map((s) => instantShellLabel(s, host.os)).join(" or ")}.`);
    }
    const root = f.as_root === true ? { sudoItem: f.sudo_item?.trim() ?? "" } : undefined;
    const rootProblem = root ? instantRootProblem(f.shell, host.os) : null;
    if (rootProblem) throw new StoreError(422, rootProblem);
    const write: Record<string, unknown> = { title: f.title, host: f.host, shell: f.shell, command: f.command, timeout_s: f.timeout_s, icon: f.icon, color: f.color };
    // The rollback, running as root and the sudo password item as shown: none shown is none kept.
    const keep = (k: string, v: unknown) => { if (v !== undefined) write[k] = v; else if (cur && cur.fields[k] !== undefined) write[k] = null; };
    keep("rollback", f.rollback || undefined);
    keep("as_root", root ? true : undefined);
    keep("sudo_item", root?.sudoItem || undefined);
    const digest = instantDigest(id, host, f.shell, f.command, f.timeout_s, root);
    const db = this.hub.db;
    db.transaction(() => {
      db.prepare("INSERT INTO instant_approvals (action_id, digest, approved_at, device_id) VALUES (?, ?, ?, ?) ON CONFLICT(action_id) DO UPDATE SET digest = excluded.digest, approved_at = excluded.approved_at, device_id = excluded.device_id")
        .run(id, digest, nowIso(), deviceId ?? null);
      db.prepare("DELETE FROM instant_lapsed WHERE action_id = ?").run(id);
      // The hub's own stamp wins over any device's, so what is stored is what was approved.
      if (cur) store.patch(id, write);
      else store.create("instant_action", write, "personal", id);
    }).immediate();
    // A write that changed nothing (the same fields saved again) sets off no hook: its display copies follow here.
    return this.heal(id) ?? store.get(id)!;
  }

  /** POST /instant-actions/:id/unapprove: the owner takes the approval back. The action stays, as a draft. */
  unapprove(id: string): Entity {
    this.assertOn();
    const e = this.hub.store.get(id);
    if (!e || e.kind !== "instant_action") throw new StoreError(404, "There is no instant action with that id.");
    this.hub.db.transaction(() => {
      this.hub.db.prepare("DELETE FROM instant_approvals WHERE action_id = ?").run(id);
      this.hub.db.prepare("DELETE FROM instant_lapsed WHERE action_id = ?").run(id);
    })();
    return this.heal(id) ?? this.hub.store.get(id)!;
  }

  /** Why an action may not run now, or null when the owner's approval still matches it and its machine. */
  private needsApproval(id: string, e: Entity, host: Host): InstantNeedsApproval | null {
    const row = this.approval(id);
    if (!row) return this.lapsedReason(id) ?? "never";
    if (this.digestOf(id, e.fields, host) === row.digest) return null;
    // Fields only change by writes, which heal at once: what no longer matches here is the machine.
    this.healQuietly(id);
    return this.lapsedReason(id) ?? "machine_changed";
  }

  /** The run a request_id started for this action in the last 10 minutes. */
  private byRequest(id: string, requestId: string): ActionRow | null {
    const since = new Date(Date.now() - REQUEST_MEMORY_MS).toISOString();
    const rows = this.hub.chatDb.prepare("SELECT * FROM ai_actions WHERE session_id = ? AND created_at >= ? ORDER BY created_at DESC").all(instantSession(id), since) as ActionRow[];
    return rows.find((r) => payloadOf(r).request_id === requestId) ?? null;
  }

  private goingRow(id: string): ActionRow | null {
    const g = this.running.get(id);
    const mine = g ? this.hub.ai.hosts.get(g.runId) : null;
    if (mine?.status === "running") return mine;
    return (this.hub.chatDb.prepare("SELECT * FROM ai_actions WHERE session_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1").get(instantSession(id)) as ActionRow | undefined) ?? null;
  }

  /** Wait for `done`, at most `ms`. */
  private async hold(done: Promise<unknown>, ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([done.then(() => undefined, () => undefined), new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
    clearTimeout(timer);
  }

  /** The run as answered: 200 once it ended, 202 while it runs. */
  private answer(id: string, runId: string): { status: 200 | 202; run: InstantRun } {
    const run = this.toRun(this.hub.ai.hosts.get(runId)!, id, false);
    return { status: run.state === "running" ? 202 : 200, run };
  }

  /**
   * POST /instant-actions/:id/run: run the action as the owner approved it. Holds the answer up to 15 seconds for it to
   * end. One run at a time per action; a request_id already seen answers with the run it started.
   */
  async run(id: string, body: Record<string, unknown>): Promise<{ status: 200 | 202; run: InstantRun }> {
    this.assertOn();
    const rid = body.request_id;
    if (rid !== undefined && (typeof rid !== "string" || !rid.trim() || rid.length > 100)) throw new StoreError(422, "request_id is text of up to 100 characters.");
    const store = this.hub.store;
    const e = store.get(id);
    if (!e || e.kind !== "instant_action" || e.deleted_at) throw new StoreError(404, e?.deleted_at && e.kind === "instant_action" ? "That instant action was deleted." : "There is no instant action with that id.");
    // A press whose answer was lost and is sent again: the run it started, never a second one.
    if (typeof rid === "string") {
      const seen = this.byRequest(id, rid);
      if (seen) {
        const g = this.running.get(id);
        if (g?.runId === seen.id) await this.hold(g.done, this.holdMs);
        return this.answer(id, seen.id);
      }
    }
    const going = this.goingRow(id);
    if (going) throw new StoreError(409, "It is already running. Wait for that run to end.", undefined, { run: this.toRun(going, id, false) });
    const a = readInstantAction(e.fields);
    if (!a) throw new StoreError(422, "This instant action has no title, machine or command.");
    const host = this.machine(a.host);
    if (!host) throw new StoreError(422, `${a.host} is not in Machines any more, so the action cannot run there.`);
    if (!instantShellAllowed(a.shell, host.os)) throw new StoreError(422, `${instantShellLabel(a.shell, host.os)} does not run on ${host.name}.`);
    const rootProblem = a.as_root ? instantRootProblem(a.shell, host.os) : null;
    if (rootProblem) throw new StoreError(422, rootProblem);
    const reason = this.needsApproval(id, e, host);
    if (reason) throw new StoreError(409, INSTANT_TEXTS.needsApproval[reason], undefined, { needs_approval: true, reason });
    const how = instantWrapper(a.shell, host.os, a.as_root);
    const item = a.as_root ? a.sudo_item : undefined;
    const started = this.hub.ai.hosts.runApproved({
      sessionId: instantSession(id), host, command: a.command, purpose: `Instant action: ${a.title}`, rollback: a.rollback ?? null, timeoutS: a.timeout_s,
      lookup: this.readsOnly(e.fields, host), quote: how.quote,
      // The sudo password is read from the password manager only now, used once and cut from the output.
      prepare: async (filled) => how.wrap(filled, item ? await this.sudoPassword(item) : undefined),
      payload: JSON.stringify({ local: host.local, ...(typeof rid === "string" ? { request_id: rid } : {}) }),
    });
    const done = started.done.then(
      () => undefined,
      (err) => { console.error(`[instant] a run of ${id.slice(0, 8)} did not start: ${errCode(err)}`); },
    ).finally(() => {
      if (this.running.get(id)?.runId === started.id) this.running.delete(id);
      this.healQuietly(id);
    });
    this.running.set(id, { runId: started.id, done });
    this.healQuietly(id);
    await this.hold(done, this.holdMs);
    return this.answer(id, started.id);
  }

  /** Reads a password manager item's password in the hub's own process (tests put a stand-in here). */
  readSecret: (item: string) => Promise<string> = (item) => secretValue(this.hub, item);

  /** The password of a sudo password item, for one run. */
  private async sudoPassword(item: string): Promise<string> {
    try {
      return await this.readSecret(item);
    } catch (e) {
      throw new Error(`Could not read the sudo password from ${item}: ${(e as Error).message}`);
    }
  }

  private action(id: string): Entity {
    this.assertOn();
    const e = this.hub.store.get(id);
    if (!e || e.kind !== "instant_action") throw new StoreError(404, "There is no instant action with that id.");
    return e;
  }

  /** GET /instant-actions/:id/runs: newest first, without output. */
  runs(id: string, limit: number): InstantRun[] {
    this.action(id);
    const n = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 10;
    return this.rows(id, n).map((r) => this.toRun(r, id, false));
  }

  /** GET /instant-actions/:id/runs/:run_id: with its output; `waitS` holds the answer until it ends (at most 20 s). */
  async oneRun(id: string, runId: string, waitS: number): Promise<InstantRun> {
    this.action(id);
    let row = this.hub.ai.hosts.get(runId);
    if (!row || row.session_id !== instantSession(id)) throw new StoreError(404, "There is no such run of this instant action.");
    const wait = Number.isFinite(waitS) ? Math.min(20, Math.max(0, waitS)) : 0;
    const g = this.running.get(id);
    if (row.status === "running" && wait > 0 && g?.runId === runId) {
      await this.hold(g.done, wait * 1000);
      row = this.hub.ai.hosts.get(runId) ?? row;
    }
    return this.toRun(row, id, true);
  }

  /** A run as clients read it. The output, only when asked for, is cleaned of the hub's own secrets once more and capped. */
  private toRun(row: ActionRow, actionId: string, withOutput: boolean): InstantRun {
    const states: InstantRunState[] = ["running", "done", "failed", "interrupted"];
    const state = (states as string[]).includes(row.status) ? row.status as InstantRunState : "failed";
    const p = payloadOf(row);
    const timedOut = row.timed_out === 1;
    // A run the hub's restart stopped has no end time: the hub was not there to see it end.
    const ended = state === "done" || state === "failed" || (state === "interrupted" && timedOut);
    return {
      id: row.id, action_id: actionId, host: row.host, ...(p.local ? { local: true } : {}), state, started_at: row.created_at,
      ...(ended && row.ran_at ? { ended_at: row.ran_at } : {}),
      exit_code: row.exit_code ?? null, timed_out: timedOut, ...(typeof row.ms === "number" ? { ms: row.ms } : {}),
      ...(withOutput && typeof row.output === "string" ? { output: redactValues(row.output, this.hub.ai.hosts.hiddenValues()).slice(0, 20_000) } : {}),
      journal_id: row.journal_id ?? "",
    };
  }
}
