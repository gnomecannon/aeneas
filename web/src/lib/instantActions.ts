import { useEffect, useState } from "react";
import {
  INSTANT_LIMITS, INSTANT_TEXTS, barActionId, barActionOf, instantApproved,
  instantCommandProblem, instantDurationWords, instantIssueMessage, instantResultLine, instantRootProblem, instantShellLabel, instantShellsFor, instantTextIssue,
  readInstantAction, type Entity, type InstantAction, type InstantApproveBody, type InstantColor, type InstantHost, type InstantIcon,
  type InstantNeedsApproval, type InstantRun, type InstantShell,
} from "@everythingapp/shared";
import { HubError, type HubClient, type InstantPress } from "../sync/api";
import { plainError } from "./errors";

/**
 * Instant actions on the web, Windows and Android (CONTRACT.md, Tech: instant actions; packages/shared
 * `instantActions.ts` has the kind's rules and the words every client shares). This file is what the screens need that
 * is not drawing: the editor's checks and what it sends, the assistant's card, the bottom bar's places for actions,
 * following a run, and three small shared states (which action's sheet is open, whether the hub runs commands, and the
 * machines it offers).
 */

/** The web's own words, beside the shared `INSTANT_TEXTS`. */
export const INSTANT_UI = {
  intro: "Buttons that each run one saved command on one of your machines, after a slide.",
  noneHelp: "Add one with New, or ask the assistant to write one. Each one runs only after you have read it and slid Slide up to save.",
  new: "New",
  newTitle: "New instant action",
  editTitle: "Edit instant action",
  details: "Details",
  edit: "Edit",
  run: "Run",
  all: "All instant actions",
  delete: "Delete",
  deleted: (title: string) => `Deleted: ${title}`,
  undo: "Undo",
  cancel: "Cancel",
  machine: "Machine",
  shell: "Shell",
  command: "Command",
  timeLimit: "Time limit",
  timeLimitNote: "In seconds, from 5 to 3600. It is stopped after this, with everything it started.",
  rollback: "Rollback (how to undo it)",
  rollbackNote: "In words or as a command. It is shown before it runs and written into the change journal with each run.",
  title: "Title",
  icon: "Icon",
  color: "Color",
  secretsNote: "Keep passwords and keys in your password manager and write {{secret:Name}} where one goes: it is filled in only when the command runs.",
  saveFirst: "Read the command, then slide up to save it for running.",
  fixFirst: "Fill in what is missing and fix anything marked above to save it.",
  clearsApproval: "Saving this change as a draft takes away its approval: it runs only after you slide Slide up to save again.",
  draftSaved: "Saved as a draft. It runs only after you slide Slide up to save.",
  nothingChanged: "Nothing changed.",
  approvedOn: (device: string | undefined, at: string) => `Saved for running${device ? ` on ${device}` : ""}, ${at}.`,
  notApproved: "Not saved for running.",
  takeBack: "Take back approval",
  takeBackNote: "It stays here, and runs only after you slide Slide up to save again.",
  byAssistant: "Written by the assistant.",
  recentRuns: "Recent runs",
  noRuns: "No runs yet.",
  output: "Output",
  noOutput: "No output.",
  outputGone: "The hub no longer keeps this output (Settings, Connection, What the hub keeps).",
  copied: "Copied",
  exitCode: (code: number | null) => (code === null ? "No exit code." : `Exit code ${code}.`),
  started: (at: string) => `Started ${at}.`,
  inBar: "In the bottom bar.",
  addedToBar: "Added to the bottom bar.",
  hostsOff: "Commands on machines are off on this hub.",
  machinesLoading: "Getting your machines from the hub.",
  machinesFailed: (why: string) => `Could not get your machines: ${why} Type the machine's name instead.`,
  noMachines: "No machines yet. Add one in Tech, Overview, then come back.",
  notInMachines: (host: string) => `${host} (not in Machines)`,
  undoLine: "How to undo it",
  preflightTitle: "Before it runs",
  loading: "Getting the instant action from the hub.",
  gone: "This instant action was deleted.",
  hostSection: "Instant actions",
  hostNone: (host: string) => `No instant actions for ${host}.`,
  newForHost: "New instant action",
  alreadyRunning: "It was running already. This is that run.",
  followed: "The hub's answer was lost on the way, so this follows the run it started.",
  lost: "The hub did not answer, and it shows no run since you slid, so nothing ran. Slide again to run it.",
  unknown: "The hub did not answer, so it is not known yet whether it started. Check again before you run it again.",
  checkAgain: "Check again",
  followTrouble: "The hub can't be reached right now. Trying again.",
  lastRun: "Last run",
  saveSlideAria: "Slide up to save this instant action",
  runSlideAria: "Slide up to run this instant action",
} as const;

/** Each icon's name, for the picker and a screen reader. */
export const INSTANT_ICON_LABELS: Record<InstantIcon, string> = {
  bolt: "Bolt", power: "Power", play: "Play", stop: "Stop", restart: "Restart", trash: "Trash", shield: "Shield", terminal: "Terminal",
};

/** Each color's name: the theme's accent, or one of its status colors (problem, needs a look, fine). */
export const INSTANT_COLOR_LABELS: Record<InstantColor, string> = {
  accent: "Accent", danger: "Problem", warn: "Needs a look", ok: "Fine",
};

export const OS_NAMES: Record<string, string> = { linux: "Linux", macos: "macOS", windows: "Windows" };

// ---------- the editor ----------

/** What the editor holds: the time limit as typed, so it can be half written. */
export interface InstantDraft {
  title: string;
  host: string;
  shell: InstantShell;
  command: string;
  /** Run as root (Linux and macOS, Bash or Python), with the sudo password from `sudoItem` (empty: sudo asks none). */
  asRoot: boolean;
  sudoItem: string;
  timeout: string;
  rollback: string;
  icon: InstantIcon;
  color: InstantColor;
}

/** The editor's start: an action's fields as stored, or a new one (on `host` when made from a machine's page). */
export function instantDraftFrom(fields?: Record<string, unknown> | null, host?: string | null): InstantDraft {
  const a = fields ? readInstantAction(fields) : null;
  return {
    title: a?.title ?? "",
    host: a?.host ?? (host ?? "").trim().toLowerCase(),
    shell: a?.shell ?? "default",
    command: a?.command ?? "",
    asRoot: a?.as_root ?? false,
    sudoItem: a?.sudo_item ?? "",
    timeout: String(a?.timeout_s ?? INSTANT_LIMITS.timeoutDefault),
    rollback: a?.rollback ?? "",
    icon: a?.icon ?? "bolt",
    color: a?.color ?? "accent",
  };
}

/** A pasted Windows line end becomes a plain one (CONTRACT.md: clients turn `\r\n` into `\n`), and so does a lone `\r`. */
export const plainLines = (s: string) => s.replace(/\r\n?/g, "\n");

export type InstantDraftField = "title" | "host" | "shell" | "command" | "asRoot" | "sudoItem" | "timeout" | "rollback";

/** The time limit as whole seconds, or null when it is not one from 5 to 3600. */
export function draftTimeout(t: string): number | null {
  const s = t.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= INSTANT_LIMITS.timeoutMin && n <= INSTANT_LIMITS.timeoutMax ? n : null;
}

/** Shells named "Bash or Python", "PowerShell or Python". */
const orList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

/**
 * What the editor says under each field before anything is sent, by the rules the hub refuses with (422) and in the
 * same words. `hosts`: the machines the hub offers, or null while they are not known (offline), when the machine and
 * shell are left to the hub.
 */
export function instantDraftProblems(d: InstantDraft, hosts: InstantHost[] | null): Partial<Record<InstantDraftField, string>> {
  const out: Partial<Record<InstantDraftField, string>> = {};
  const title = d.title.trim();
  const titleIssue = instantTextIssue(d.title, { lines: false, secrets: false });
  if (titleIssue) out.title = instantIssueMessage("title", titleIssue);
  else if (!title) out.title = "Give it a title.";
  else if (title.length > INSTANT_LIMITS.title) out.title = `The title is longer than ${INSTANT_LIMITS.title} characters.`;

  const host = d.host.trim().toLowerCase();
  const hostIssue = instantTextIssue(d.host, { lines: false, secrets: false });
  const machine = hosts?.find((h) => h.name.toLowerCase() === host);
  if (hostIssue) out.host = instantIssueMessage("machine name", hostIssue);
  else if (!host) out.host = "Choose a machine.";
  else if (/\s/.test(host)) out.host = "A machine's name has no spaces.";
  else if (host.length > INSTANT_LIMITS.host) out.host = `The machine's name is longer than ${INSTANT_LIMITS.host} characters.`;
  else if (hosts && !machine) out.host = `${host} is not in Machines. Choose one of your machines.`;

  if (machine) {
    const offered = machine.shells.length ? machine.shells : instantShellsFor(machine.os);
    if (!offered.includes(d.shell)) {
      out.shell = `${instantShellLabel(d.shell, machine.os)} does not run on ${machine.name}. Choose ${orList(offered.map((s) => instantShellLabel(s, machine.os)))}.`;
    }
  }

  const command = instantCommandProblem(plainLines(d.command));
  if (command) out.command = command;

  if (d.asRoot) {
    // The machine's OS when it is known; the shell alone while it is not.
    const root = instantRootProblem(d.shell, machine?.os ?? "linux");
    if (root) out.asRoot = root;
    const itemIssue = instantTextIssue(d.sudoItem, { lines: false, secrets: true });
    if (itemIssue) out.sudoItem = instantIssueMessage("sudo password item", itemIssue);
    else if (d.sudoItem.trim().length > INSTANT_LIMITS.sudoItem) out.sudoItem = `The sudo password item's name is longer than ${INSTANT_LIMITS.sudoItem} characters.`;
  }

  if (draftTimeout(d.timeout) === null) out.timeout = `The time limit is a whole number of seconds from ${INSTANT_LIMITS.timeoutMin} to ${INSTANT_LIMITS.timeoutMax}.`;

  const rollback = plainLines(d.rollback);
  const rollbackIssue = instantTextIssue(rollback, { lines: true, secrets: true });
  if (rollbackIssue) out.rollback = instantIssueMessage("rollback", rollbackIssue);
  else if (rollback.length > INSTANT_LIMITS.rollback) out.rollback = `The rollback is longer than ${INSTANT_LIMITS.rollback.toLocaleString("en-US")} characters.`;
  return out;
}

/** The fields as they are saved: a machine's name trimmed and lowercased, plain line ends, an empty rollback as none. */
export function instantFieldsOf(d: InstantDraft): InstantApproveBody["fields"] {
  return {
    title: d.title.trim(),
    host: d.host.trim().toLowerCase(),
    shell: d.shell,
    command: plainLines(d.command),
    // Only when it runs as root; the sudo password item trimmed, empty as none.
    ...(d.asRoot ? { as_root: true, ...(d.sudoItem.trim() ? { sudo_item: d.sudoItem.trim() } : {}) } : {}),
    timeout_s: draftTimeout(d.timeout) ?? INSTANT_LIMITS.timeoutDefault,
    // Empty is none, sent as it is: the approve route writes exactly what was shown, a rollback taken out included.
    rollback: plainLines(d.rollback).trim() ? plainLines(d.rollback) : "",
    icon: d.icon,
    color: d.color,
  };
}

/** Slide up to save's body: exactly the fields shown, and `create` for an action the hub does not have yet. */
export function instantApproveBody(d: InstantDraft, isNew: boolean): InstantApproveBody {
  return { fields: instantFieldsOf(d), ...(isNew ? { create: true as const } : {}) };
}

/** The same body from an action as stored (its sheet and the assistant's card save what they show). */
export function instantApproveBodyOf(a: InstantAction): InstantApproveBody {
  return {
    fields: {
      title: a.title, host: a.host, shell: a.shell, command: a.command,
      ...(a.as_root ? { as_root: true, ...(a.sudo_item ? { sudo_item: a.sudo_item } : {}) } : {}),
      timeout_s: a.timeout_s, rollback: a.rollback ?? "", icon: a.icon, color: a.color,
    },
  };
}

/**
 * What Save as draft writes through sync: the fields that changed (all of them for a new action), with the owner as
 * who wrote it last; null when nothing changed. Never the hub's own fields: approval is the slide's alone.
 */
export function instantDraftPatch(d: InstantDraft, stored?: Record<string, unknown> | null): Record<string, unknown> | null {
  const next = instantFieldsOf(d) as Record<string, unknown>;
  if (!stored) return { ...next, source: "owner" };
  const was = readInstantAction(stored);
  const before: Record<string, unknown> = was ? { ...instantApproveBodyOf(was).fields } : {};
  const changed: Record<string, unknown> = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== before[k]));
  // Running as root turned off, or its sudo password item taken out: written as off and empty.
  if (before.as_root && !next.as_root) changed.as_root = false;
  if (before.sudo_item && !next.sudo_item) changed.sudo_item = "";
  return Object.keys(changed).length ? { ...changed, source: "owner" } : null;
}

// ---------- the assistant's card ----------

/**
 * What the card under an assistant reply shows (CONTRACT.md, AI, Instant actions from the assistant): `loading` until
 * the action is on this device, `gone` once it is deleted or the hub has none, `draft` (read it, then the save slide)
 * while it is not saved for running, and `saved` after.
 */
export type InstantCardFace =
  | { state: "loading"; line: string }
  | { state: "gone"; line: string }
  | { state: "draft"; line: string; action: InstantAction }
  | { state: "saved"; line: string; action: InstantAction };

export function instantCardFace(e: Entity | null | undefined): InstantCardFace {
  if (e === undefined) return { state: "loading", line: INSTANT_UI.loading };
  const action = e && !e.deleted_at && e.kind === "instant_action" ? readInstantAction(e.fields) : null;
  if (!action) return { state: "gone", line: INSTANT_UI.gone };
  if (instantApproved(e!.fields)) return { state: "saved", line: INSTANT_TEXTS.savedFromChat, action };
  return { state: "draft", line: INSTANT_TEXTS.assistantWrote, action };
}

// ---------- lines every screen shows ----------

/** "nas, Default shell, 10 minutes": where and how it runs, in one line. */
export function instantWhere(a: Pick<InstantAction, "host" | "shell" | "timeout_s">, os?: string): string {
  return `${a.host}, ${instantShellLabel(a.shell, os)}, ${instantDurationWords(a.timeout_s)}`;
}

/** The last-run line of a list row: the shared result line for the action's last run, or "Not run yet." */
export function instantLastRunLine(a: Pick<InstantAction, "last_run" | "timeout_s" | "host">): string {
  return instantResultLine(a.last_run ? { ...a.last_run, host: a.host } : null, a.timeout_s);
}

/** Why it needs the slide again, as the contract words it: the hub's reason, else "never" for a copy shown unsaved. */
export function instantNeedsLine(reason: InstantNeedsApproval | null | undefined): string {
  return INSTANT_TEXTS.needsApproval[reason ?? "never"];
}

/**
 * What the sheet does with one press's outcome: follow a run (`run`), put the save slide first (`needs`), say the hub's
 * words (`error`), or, after a lost answer, either offer the slide again (`note` alone: nothing ran) or ask the hub
 * again first (`ask`: nobody knows yet, so no slide until it is known).
 */
export interface InstantPressFace {
  run?: InstantRun;
  needs?: InstantNeedsApproval;
  note?: string;
  error?: string;
  ask?: boolean;
}

export function instantPressFace(p: InstantPress): InstantPressFace {
  switch (p.kind) {
    case "run": return { run: p.run, ...(p.already ? { note: INSTANT_UI.alreadyRunning } : p.followed ? { note: INSTANT_UI.followed } : {}) };
    case "needs_approval": return { needs: p.reason };
    case "refused": return { error: p.error };
    case "lost": return { note: INSTANT_UI.lost };
    case "unknown": return { note: INSTANT_UI.unknown, ask: true };
  }
}

/** The 409 the approve or run route answers while host commands are off. */
export function isHostCommandsOff(e: unknown): boolean {
  return e instanceof HubError && e.status === 409 && /commands on machines are off/i.test(e.message);
}

// ---------- the bottom bar ----------

/** The actions that may have a place drawn: there, not deleted, readable, while Machines is on and the hub runs commands. */
export function liveActionIds(entities: Entity[], allowed: boolean): string[] {
  if (!allowed) return [];
  return entities.filter((e) => e.kind === "instant_action" && !e.deleted_at && readInstantAction(e.fields)).map((e) => e.id.toLowerCase());
}

/** A bar place's name: a screen's, or for an action its title, and "Deleted instant action" for one that is gone. */
export function barPlaceLabel(id: string, screen: (id: string) => string, titles: ReadonlyMap<string, string>): string {
  const action = barActionOf(id);
  if (action === null) return screen(id);
  return titles.get(action) ?? INSTANT_TEXTS.deleted;
}

/** The bar ids of the actions the editor offers, by title. */
export function actionBarIds(entities: Entity[], live: readonly string[]): string[] {
  const shown = new Set(live);
  return entities
    .filter((e) => shown.has(e.id.toLowerCase()))
    .map((e) => ({ id: barActionId(e.id), title: String(e.fields.title ?? "") }))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((x) => x.id);
}

// ---------- following a run ----------

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/**
 * Follows a run until it ends (CONTRACT.md: hold, then ask again with `wait=20` while it is running), calling `onRun`
 * with each answer, which carries the output so far. A hub that answers at once is asked at most once a second; one
 * out of reach is asked again after a growing pause (`onTrouble` says so), as long as the caller wants. Ends with the
 * finished run, or null when the caller stopped or the hub no longer keeps it.
 */
export async function followInstantRun(
  c: Pick<HubClient, "instantRunOne">,
  actionId: string,
  runId: string,
  opts: { onRun: (r: InstantRun) => void; onTrouble?: (why: string) => void; signal?: AbortSignal; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> },
): Promise<InstantRun | null> {
  const sleep = opts.sleep ?? pause;
  let failures = 0;
  for (;;) {
    if (opts.signal?.aborted) return null;
    const asked = Date.now();
    try {
      const { run } = await c.instantRunOne(actionId, runId, 20, opts.signal);
      failures = 0;
      opts.onRun(run);
      if (run.state !== "running") return run;
      const quick = 1000 - (Date.now() - asked);
      if (quick > 0) await sleep(quick, opts.signal);
    } catch (e) {
      if (opts.signal?.aborted) return null;
      if (e instanceof HubError && e.status === 404) return null;
      failures += 1;
      opts.onTrouble?.(plainError(e));
      await sleep(Math.min(10_000, 1000 * 2 ** Math.min(failures, 4)), opts.signal);
    }
  }
}

// ---------- small shared states ----------

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => { value = v; listeners.forEach((f) => f()); },
    use: (): T => {
      const [, bump] = useState(0);
      useEffect(() => {
        const f = () => bump((x) => x + 1);
        listeners.add(f);
        return () => { listeners.delete(f); };
      }, []);
      return value;
    },
  };
}

/** Which action's sheet is open: one sheet for the bar, the list and a machine's page, drawn by Shell. */
const sheet = store<string | null>(null);
export const openInstantSheet = (id: string) => sheet.set(id.toLowerCase());
export const closeInstantSheet = () => sheet.set(null);
export const useInstantSheet = sheet.use;
export const instantSheetOpen = sheet.get;

/**
 * Whether the hub runs commands on machines (`/health` `ai.hosts`), kept for the next visit. Unknown counts as yes, so
 * an action's place does not vanish while the hub is out of reach; the hub refuses a run anyway when they are off.
 */
const HOST_COMMANDS_KEY = "ea-host-commands";
const hostCommands = store<boolean | null>((() => {
  try { const v = localStorage.getItem(HOST_COMMANDS_KEY); return v === "1" ? true : v === "0" ? false : null; } catch { return null; }
})());
export function setHostCommands(on: boolean): void {
  if (hostCommands.get() === on) return;
  try { localStorage.setItem(HOST_COMMANDS_KEY, on ? "1" : "0"); } catch { /* private window */ }
  hostCommands.set(on);
}
let askedHostCommands = false;
export function refreshHostCommands(c: HubClient | null): void {
  if (!c || askedHostCommands) return;
  askedHostCommands = true;
  void c.health().then((h) => { if (typeof h.ai?.hosts === "boolean") setHostCommands(h.ai.hosts); }, () => { askedHostCommands = false; });
}
export function useHostCommands(c: HubClient | null): boolean {
  const v = hostCommands.use();
  useEffect(() => refreshHostCommands(c), [c]);
  return v !== false;
}

/** The machines an action may run on (`GET /instant-actions/hosts`), asked once a minute at most. */
const hostsState = store<{ hosts: InstantHost[] | null; error: string; at: number }>({ hosts: null, error: "", at: 0 });
let hostsLoading: Promise<void> | null = null;
export function loadInstantHosts(c: HubClient | null, fresh = false): Promise<void> {
  const s = hostsState.get();
  if (!c) { if (!s.hosts) hostsState.set({ ...s, error: "Not connected to a hub." }); return Promise.resolve(); }
  if (!fresh && s.hosts && Date.now() - s.at < 60_000) return Promise.resolve();
  hostsLoading ??= c.instantHosts()
    .then((r) => { hostsState.set({ hosts: r.hosts, error: "", at: Date.now() }); setHostCommands(true); })
    .catch((e) => {
      if (isHostCommandsOff(e)) setHostCommands(false);
      hostsState.set({ ...hostsState.get(), error: plainError(e) });
    })
    .finally(() => { hostsLoading = null; });
  return hostsLoading;
}
export function useInstantHosts(c: HubClient | null, fresh = false): { hosts: InstantHost[] | null; error: string } {
  const s = hostsState.use();
  useEffect(() => { void loadInstantHosts(c, fresh); }, [c, fresh]);
  return { hosts: s.hosts, error: s.error };
}
/** A machine's OS from the hub's list, for the shell's name (PowerShell on Windows). */
export const hostOs = (hosts: InstantHost[] | null, name: string): string | undefined => hosts?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.os;
