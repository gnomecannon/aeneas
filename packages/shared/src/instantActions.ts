import { z } from "zod";

/**
 * Instant actions (CONTRACT.md section 2, `instant_action`, and section 3, Tech: instant actions; module `homelab`): a
 * button that runs one command the owner saved, on one of their machines, after a slide. The kind's fields and their
 * rules are here for the hub, which enforces them, and for the web client, which checks before it sends; EACore
 * `InstantActions.swift` keeps the same rules and words, and both sides read test/instant-action-cases.json.
 *
 * A command runs only in the exact form the owner approved: approval is kept by the hub alone (its own table and a
 * digest of the command, its machine, shell and time limit), so the display fields here (`approved_at` and the rest)
 * are copies the hub writes and puts back whenever anyone else writes them.
 */

/** How long each text may be, and the time limit's range and default, in seconds. */
export const INSTANT_LIMITS = {
  title: 60,
  host: 100,
  command: 16_000,
  rollback: 2_000,
  sudoItem: 200,
  timeoutMin: 5,
  timeoutMax: 3_600,
  timeoutDefault: 600,
  session: 200,
  device: 200,
} as const;

/** `default` is the machine's own shell (PowerShell on Windows, the login shell elsewhere), as the assistant's commands run. */
export const INSTANT_SHELLS = ["default", "bash", "python"] as const;
export const InstantShell = z.enum(INSTANT_SHELLS);
export type InstantShell = z.infer<typeof InstantShell>;

/** The icons a button may have. Clients draw each with their own symbol set (EACore maps them to SF Symbols). */
export const INSTANT_ICONS = ["bolt", "power", "play", "stop", "restart", "trash", "shield", "terminal"] as const;
export const InstantIcon = z.enum(INSTANT_ICONS);
export type InstantIcon = z.infer<typeof InstantIcon>;

/** A button's color: the theme's accent, or one of its status colors (problem, needs a look, fine). */
export const INSTANT_COLORS = ["accent", "danger", "warn", "ok"] as const;
export const InstantColor = z.enum(INSTANT_COLORS);
export type InstantColor = z.infer<typeof InstantColor>;

export const InstantRisk = z.enum(["low", "medium", "high"]);
export type InstantRisk = z.infer<typeof InstantRisk>;

export const InstantRunState = z.enum(["running", "done", "failed", "interrupted"]);
export type InstantRunState = z.infer<typeof InstantRunState>;

/** Why a run was refused until the owner saves the action again with the slide (409 `needs_approval`). */
export type InstantNeedsApproval = "never" | "changed" | "machine_changed";

export type InstantOs = "linux" | "macos" | "windows";

/** The shells each kind of machine offers: Windows has no bash to rely on. */
export const INSTANT_SHELLS_BY_OS: Record<InstantOs, readonly InstantShell[]> = {
  linux: ["default", "bash", "python"],
  macos: ["default", "bash", "python"],
  windows: ["default", "python"],
};

/** The shells a machine with this OS offers; none for an OS the hub does not run commands on. */
export function instantShellsFor(os: unknown): readonly InstantShell[] {
  return typeof os === "string" && Object.prototype.hasOwnProperty.call(INSTANT_SHELLS_BY_OS, os) ? INSTANT_SHELLS_BY_OS[os as InstantOs] : [];
}

export function instantShellAllowed(shell: unknown, os: unknown): boolean {
  return instantShellsFor(os).includes(shell as InstantShell);
}

/** A shell's name in the editor's picker and the sheet: the default one is named for what it is on that machine. */
export function instantShellLabel(shell: unknown, os: unknown): string {
  if (shell === "bash") return "Bash";
  if (shell === "python") return "Python";
  return os === "windows" ? "PowerShell" : "Default shell";
}

/**
 * Why an action cannot run as root with this shell on a machine of this OS, or null when it can (`as_root`, since
 * 2026-12-07): through sudo, on Linux and macOS, with Bash or Python, whose script goes on standard input.
 */
export function instantRootProblem(shell: unknown, os: unknown): string | null {
  if (os === "windows") return "Run as root is for Linux and Mac machines. On Windows, an administrator's SSH session already runs as administrator.";
  if (os !== "linux" && os !== "macos") return "Run as root is for Linux and Mac machines.";
  if (shell !== "bash" && shell !== "python") return "Run as root runs Bash or Python. Choose one of them as the shell.";
  return null;
}

/** Whether a machine of this OS can run actions as root at all (the editor shows the switch only then). */
export function instantRootOffered(os: unknown): boolean {
  return os === "linux" || os === "macos";
}

// ---------- what a command, a rollback, a title or a machine name may hold ----------

/** Control characters but line feed and tab: C0, DEL and C1. A pasted `\r\n` is turned into `\n` by clients before saving. */
const CONTROL_IN_LINES = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
/** For one-line fields: every control character, line breaks and tabs included. */
const CONTROL_IN_LINE = /[\u0000-\u001F\u007F-\u009F]/;
/**
 * Characters that do not show but change what text says: zero-width ones and the bidirectional controls (U+200B to
 * U+200F, U+202A to U+202E, U+2066 to U+2069, U+FEFF, and the Arabic letter mark U+061C). Text that reads one way and
 * runs another is the trick they allow, so a command holding one is refused rather than shown.
 */
const INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

/** `{{secret:Item}}` or `{{secret:Item/field}}`: the hub fills these from the password manager only when the command runs. */
export const INSTANT_SECRET_REF = /\{\{\s*secret:([^{}]+?)\s*\}\}/g;

/**
 * Secrets typed into a command as they are, by shapes that are surely one (unlike `password=...`, which a script may
 * well name without holding one). A command is synced to every device, so these are refused and the owner is sent to
 * the password manager. Real keys and tokens are random, so the looser shapes also need a digit (and a bearer token a
 * letter, and to start with one or a digit): `grep Bearer /var/log/app.log` and `Bearer $TOKEN` stay commands. SSH
 * security key types (`sk-ssh-...`, `sk-ecdsa-...`) are names, not keys.
 */
export const INSTANT_SECRET_PATTERNS: readonly { looks_like: string; pattern: RegExp }[] = [
  { looks_like: "a private key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { looks_like: "an AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { looks_like: "an API key", pattern: /\bsk-(?!ssh-|ecdsa-)(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{20,}/ },
  { looks_like: "a GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/ },
  { looks_like: "a Slack token", pattern: /\bxox[a-z]-(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9-]{10,}/ },
  { looks_like: "a bearer token", pattern: /\bbearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9])(?=[A-Za-z0-9._~+/=-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9._~+/=-]{19,}/i },
];

export type InstantTextIssue =
  | { kind: "control"; char: string }
  | { kind: "invisible"; char: string }
  | { kind: "secret"; looks_like: string };

/** A character as the messages name it: `U+202E`. */
function codeOf(ch: string): string {
  return `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * What is wrong with a text, or null. `lines`: line breaks and tabs are allowed (a command, a rollback), else the text
 * is one line (a title, a machine name). `secrets`: literal secrets are refused, while `{{secret:Name}}` is fine.
 * Control characters are named before invisible ones, and both before a secret.
 */
export function instantTextIssue(text: string, opts: { lines: boolean; secrets: boolean }): InstantTextIssue | null {
  const control = (opts.lines ? CONTROL_IN_LINES : CONTROL_IN_LINE).exec(text);
  if (control) return { kind: "control", char: codeOf(control[0]) };
  const invisible = INVISIBLE.exec(text);
  if (invisible) return { kind: "invisible", char: codeOf(invisible[0]) };
  if (opts.secrets) {
    const bare = text.replace(INSTANT_SECRET_REF, "");
    for (const s of INSTANT_SECRET_PATTERNS) if (s.pattern.test(bare)) return { kind: "secret", looks_like: s.looks_like };
  }
  return null;
}

export type InstantTextField = "title" | "machine name" | "command" | "rollback" | "sudo password item";

/** The message the hub refuses with (422) and the editor shows under the field. */
export function instantIssueMessage(field: InstantTextField, issue: InstantTextIssue): string {
  const the = `The ${field}`;
  switch (issue.kind) {
    case "control":
      return field === "command" || field === "rollback"
        ? `${the} has a control character (${issue.char}). Only line breaks and tabs may be in it.`
        : `${the} has a line break or control character (${issue.char}). Keep it to one line.`;
    case "invisible":
      return `${the} has a character that does not show (${issue.char}) and can hide what it says. Take it out.`;
    case "secret":
      return `${the} holds what looks like ${issue.looks_like}. Keep it in your password manager and write {{secret:Name}} in its place.`;
  }
}

/** The first problem with a command, as the hub would refuse it, or null: for the editor to say before it sends. */
export function instantCommandProblem(command: string): string | null {
  if (!command.trim()) return "The command is empty.";
  if (command.length > INSTANT_LIMITS.command) return `The command is longer than ${INSTANT_LIMITS.command.toLocaleString("en-US")} characters.`;
  const issue = instantTextIssue(command, { lines: true, secrets: true });
  return issue ? instantIssueMessage("command", issue) : null;
}

function checked(field: InstantTextField, s: z.ZodString, opts: { lines: boolean; secrets: boolean }) {
  return s.superRefine((v, ctx) => {
    const issue = instantTextIssue(v, opts);
    if (issue) ctx.addIssue({ code: "custom", message: instantIssueMessage(field, issue) });
  });
}

const iso = z.string().min(10).max(40);

/** The last run, as a display copy on the action (the hub writes it; never the output, which stays on the hub). */
export const InstantLastRun = z.object({
  id: z.string().min(1).max(100),
  at: iso,
  state: InstantRunState,
  exit_code: z.number().int().nullable(),
  ms: z.number().int().min(0).optional(),
  timed_out: z.boolean().optional(),
  /** Ran on the hub's own machine: an exit code of 255 is then the command's own, not SSH failing to reach it. */
  local: z.boolean().optional(),
});
export type InstantLastRun = z.infer<typeof InstantLastRun>;

/**
 * The fields of an `instant_action`. Personal space only. Every check is on its own field (none on the whole object),
 * so the hub's partial patches check each field they name the same way.
 */
export const InstantActionFields = z.object({
  title: checked("title", z.string().trim().min(1).max(INSTANT_LIMITS.title), { lines: false, secrets: false }),
  /** The machine's name as Machines has it, lowercased. Changing it, the shell, the command or the time limit takes the approval away. */
  host: checked("machine name", z.string().trim().toLowerCase().min(1).max(INSTANT_LIMITS.host).regex(/^\S+$/, "A machine's name has no spaces."), { lines: false, secrets: false }),
  shell: InstantShell.default("default"),
  command: checked("command", z.string().min(1).max(INSTANT_LIMITS.command).refine((s) => s.trim().length > 0, "The command is empty."), { lines: true, secrets: true }),
  timeout_s: z.number().int().min(INSTANT_LIMITS.timeoutMin).max(INSTANT_LIMITS.timeoutMax).default(INSTANT_LIMITS.timeoutDefault),
  /** Runs as root through sudo (Linux and macOS, Bash or Python; `instantRootProblem`). Changing it takes the approval away. */
  as_root: z.boolean().optional(),
  /** With `as_root`: the password manager item whose password sudo gets, only when it runs. Empty: sudo asks none. */
  sudo_item: checked("sudo password item", z.string().trim().max(INSTANT_LIMITS.sudoItem), { lines: false, secrets: true }).optional(),
  /** How to undo it, in words or as a command: shown before it runs and written into the change journal with each run. */
  rollback: checked("rollback", z.string().max(INSTANT_LIMITS.rollback), { lines: true, secrets: true }).optional(),
  icon: InstantIcon.default("bolt"),
  color: InstantColor.default("accent"),
  /** Who wrote it last: the owner, or the assistant (`save_instant_action`), with the chat it was written in. */
  source: z.enum(["owner", "assistant"]).default("owner"),
  source_session: z.string().max(INSTANT_LIMITS.session).optional(),
  // Hub-managed display copies, healed on every write: whatever a device or the assistant writes here is put back.
  approved_at: iso.optional(),
  /** The name of the device the owner saved it on. */
  approved_on: z.string().max(INSTANT_LIMITS.device).optional(),
  risk: InstantRisk.optional(),
  reads_only: z.boolean().optional(),
  last_run: InstantLastRun.optional(),
});
export type InstantActionFieldsT = z.infer<typeof InstantActionFields>;

/** The body of `POST /instant-actions/:id/approve`: exactly the fields the owner saw when they slid. */
export const InstantApproveBody = z.object({
  fields: InstantActionFields.pick({ title: true, host: true, shell: true, command: true, timeout_s: true, as_root: true, sudo_item: true, rollback: true, icon: true, color: true }),
  create: z.literal(true).optional(),
});
export type InstantApproveBody = z.infer<typeof InstantApproveBody>;

/** The fields only the hub writes. The assistant's tool and a client's Save as draft leave them out. */
export const INSTANT_HUB_FIELDS = ["approved_at", "approved_on", "risk", "reads_only", "last_run"] as const;

/** Fields with the hub-managed ones taken out. */
export function instantOwnFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => !(INSTANT_HUB_FIELDS as readonly string[]).includes(k)));
}

/** The fields the approval covers (with the action's id and its machine's identity): changing one takes it away. */
export const INSTANT_APPROVAL_FIELDS = ["host", "shell", "command", "timeout_s", "as_root", "sudo_item"] as const;

/** A field the approval covers, as the hub stores it: a machine name trimmed and lowercased, the defaults filled in. */
function approvalValue(k: (typeof INSTANT_APPROVAL_FIELDS)[number], v: unknown): unknown {
  if (k === "host") return typeof v === "string" ? v.trim().toLowerCase() : v;
  if (k === "shell") return v ?? "default";
  if (k === "timeout_s") return v ?? INSTANT_LIMITS.timeoutDefault;
  if (k === "as_root") return v === true;
  if (k === "sudo_item") return typeof v === "string" ? v.trim() : "";
  return v;
}

/**
 * Whether writing `patch` over `stored` changes what the owner approved, so the action has to be saved with the slide
 * again before it runs: the editor says so before the owner sends it.
 */
export function instantClearsApproval(stored: Record<string, unknown>, patch: Record<string, unknown>): boolean {
  return INSTANT_APPROVAL_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(patch, k) && approvalValue(k, patch[k]) !== approvalValue(k, stored[k]));
}

/** Whether the hub shows it as saved for running (its display copy; the hub decides at run time). */
export function instantApproved(fields: Record<string, unknown>): boolean {
  return typeof fields.approved_at === "string" && fields.approved_at.length > 0;
}

export interface InstantAction {
  title: string;
  host: string;
  shell: InstantShell;
  command: string;
  timeout_s: number;
  as_root: boolean;
  /** Only with `as_root`. */
  sudo_item?: string;
  rollback?: string;
  icon: InstantIcon;
  color: InstantColor;
  source: "owner" | "assistant";
  source_session?: string;
  approved_at?: string;
  approved_on?: string;
  risk?: InstantRisk;
  reads_only?: boolean;
  last_run?: InstantLastRun;
}

/**
 * An action from an item's fields as stored (a synced copy, a hub row), or null without a title, machine or command.
 * A field that does not read (a value from a newer hub) falls back to its default or is left out, rather than the
 * whole button disappearing.
 */
export function readInstantAction(fields: unknown): InstantAction | null {
  if (!fields || typeof fields !== "object") return null;
  const f = fields as Record<string, unknown>;
  if (typeof f.title !== "string" || typeof f.host !== "string" || typeof f.command !== "string" || !f.command) return null;
  const pick = <T>(schema: z.ZodType<T>, v: unknown): T | undefined => {
    const r = schema.safeParse(v);
    return r.success ? r.data : undefined;
  };
  const timeout = pick(InstantActionFields.shape.timeout_s, f.timeout_s);
  const out: InstantAction = {
    title: f.title,
    host: f.host.trim().toLowerCase(),
    shell: pick(InstantShell, f.shell) ?? "default",
    command: f.command,
    timeout_s: timeout ?? INSTANT_LIMITS.timeoutDefault,
    as_root: f.as_root === true,
    icon: pick(InstantIcon, f.icon) ?? "bolt",
    color: pick(InstantColor, f.color) ?? "accent",
    source: f.source === "assistant" ? "assistant" : "owner",
  };
  if (out.as_root && typeof f.sudo_item === "string" && f.sudo_item.trim()) out.sudo_item = f.sudo_item.trim();
  if (typeof f.rollback === "string" && f.rollback) out.rollback = f.rollback;
  if (typeof f.source_session === "string") out.source_session = f.source_session;
  if (typeof f.approved_at === "string" && f.approved_at) out.approved_at = f.approved_at;
  if (typeof f.approved_on === "string") out.approved_on = f.approved_on;
  const risk = pick(InstantRisk, f.risk);
  if (risk) out.risk = risk;
  if (typeof f.reads_only === "boolean") out.reads_only = f.reads_only;
  const last = pick(InstantLastRun, f.last_run);
  if (last) out.last_run = last;
  return out;
}

// ---------- the hub's answers ----------

/** A machine an action may run on (`GET /instant-actions/hosts`), with the shells it offers. */
export interface InstantHost {
  name: string;
  os: InstantOs;
  /** The hub's own machine. */
  local: boolean;
  /** How the hub reaches it, in words ("ssh nas (admin@nas.lan)", "this machine"). */
  via: string;
  shells: InstantShell[];
}

/** One run (`POST /instant-actions/:id/run`, `GET /instant-actions/:id/runs[/:run_id]`). */
export interface InstantRun {
  id: string;
  action_id: string;
  host: string;
  local?: boolean;
  state: InstantRunState;
  started_at: string;
  ended_at?: string;
  exit_code: number | null;
  timed_out: boolean;
  ms?: number;
  /** Only from `GET /instant-actions/:id/runs/:run_id`: redacted, at most 20,000 characters; absent once retention cleared it. */
  output?: string;
  journal_id: string;
}

// ---------- words ----------

/** The words every client uses (EACore `InstantActions.Texts`). */
export const INSTANT_TEXTS = {
  title: "Instant actions",
  one: "Instant action",
  none: "No instant actions yet.",
  showCommand: "Show command",
  copy: "Copy",
  close: "Close",
  saveDraft: "Save as draft",
  slideSave: "Slide up to save",
  saving: "Saving",
  slideRun: "Slide up to run",
  running: "Running",
  addToBar: "Add to bottom bar",
  barFull: "The bottom bar is full. Make room in Settings, Theme, Bottom bar.",
  deleted: "Deleted instant action",
  assistantWrote: "The assistant wrote this. Read it before you save it.",
  savedFromChat: "Saved. Run it from Tech, Instant actions.",
  notRun: "Not run yet.",
  asRoot: "Run as root",
  sudoItem: "sudo password",
  sudoItemHint: "The password manager item whose password sudo gets, only when it runs. Leave it empty when sudo asks no password on this machine.",
  needsApproval: {
    never: "Not saved for running yet. Read the command, then slide up to save it.",
    changed: "It changed since it was saved. Read the command, then slide up to save it again.",
    machine_changed: "Its machine changed in Machines since it was saved. Read the command, then slide up to save it again.",
  } as Record<InstantNeedsApproval, string>,
} as const;

/**
 * The line the sheet and the assistant's card show for an `as_root` action: "Runs as root, with the sudo password from
 * Storage sudo." or "Runs as root. sudo must ask no password on nas."
 */
export function instantRootLine(a: { as_root?: unknown; sudo_item?: unknown; host?: unknown }): string | null {
  if (a.as_root !== true) return null;
  const item = typeof a.sudo_item === "string" ? a.sudo_item.trim() : "";
  if (item) return `Runs as root, with the sudo password from ${item}.`;
  return `Runs as root. sudo must ask no password on ${typeof a.host === "string" && a.host ? a.host : "its machine"}.`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * A time limit in words: "10 minutes", "45 seconds", "1 minute and 30 seconds", "1 hour". Whole seconds; the parts
 * that are not zero, the last joined with "and".
 */
export function instantDurationWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const parts = [
    Math.floor(s / 3600) ? plural(Math.floor(s / 3600), "hour", "hours") : "",
    Math.floor((s % 3600) / 60) ? plural(Math.floor((s % 3600) / 60), "minute", "minutes") : "",
    s % 60 ? plural(s % 60, "second", "seconds") : "",
  ].filter(Boolean);
  if (!parts.length) return "0 seconds";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * How long a run took, short: "2.1 s" under 10 seconds (never under 0.1), "14 s" under a minute, then "3 min 12 s" or
 * "3 min". Rounded with whole numbers (tenths of a second, then seconds, halves up), so every client prints the same.
 */
export function instantElapsed(ms: number): string {
  const tenths = Math.round(Math.max(0, ms) / 100);
  if (tenths < 100) {
    const t = Math.max(1, tenths);
    return `${Math.floor(t / 10)}.${t % 10} s`;
  }
  const s = Math.round(Math.max(0, ms) / 1000);
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 60)} min`;
}

/** What a run, or an action's last run, needs to be told in words. */
export interface InstantRunLike {
  state?: unknown;
  exit_code?: number | null;
  timed_out?: boolean;
  ms?: number;
  host?: string;
  local?: boolean;
}

/**
 * The result line every client shows for a run (the sheet, the list's last-run line, the machine's page):
 * "Running.", "Done in 2.1 s.", "Failed with exit code 1.", "Could not reach nas." (SSH's own exit code, 255, from a
 * machine other than the hub's), "Stopped after 10 minutes. It may be half done." (its time limit, `timeoutS`, else
 * how long it ran), "Stopped when the hub restarted. It may be half done.", and "Not run yet." with no run. A state
 * this build does not know says nothing (""). Cases: test/instant-action-cases.json.
 */
export function instantResultLine(run: InstantRunLike | null | undefined, timeoutS?: number): string {
  if (!run) return INSTANT_TEXTS.notRun;
  const half = "It may be half done.";
  if (run.state === "running") return "Running.";
  if (run.state !== "done" && run.state !== "failed" && run.state !== "interrupted") return "";
  if (run.timed_out) {
    const limit = typeof timeoutS === "number" && timeoutS > 0 ? timeoutS : typeof run.ms === "number" ? run.ms / 1000 : null;
    return limit === null ? `Stopped at its time limit. ${half}` : `Stopped after ${instantDurationWords(limit)}. ${half}`;
  }
  if (run.state === "interrupted") return `Stopped when the hub restarted. ${half}`;
  if (run.state === "done") return typeof run.ms === "number" ? `Done in ${instantElapsed(run.ms)}.` : "Done.";
  if (run.exit_code === 255 && !run.local) return `Could not reach ${run.host || "the machine"}.`;
  return typeof run.exit_code === "number" ? `Failed with exit code ${run.exit_code}.` : "Failed.";
}
