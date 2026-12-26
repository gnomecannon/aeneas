import fs from "node:fs";
import path from "node:path";
import type { Hub } from "./hub.js";

/**
 * What the hub knows about each machine and device beyond its checks and readings (Tech, since 2026-11-20), kept in
 * `<data>/machines-info.json` by name. Everything here comes from the device itself; nothing is inferred from a name:
 * - `os`: what the machine says it runs, read with its readings every 10 minutes ("Ubuntu 26.04 LTS", "Windows 11
 *   Pro", "Proxmox VE 8.0.3", a UniFi or QNAP device's model and firmware). Only machines the hub signs in to.
 * - `vm_of`, `vm_state`: a virtual machine or container on a Proxmox host the hub signs in to, as that host lists it.
 * - `category`, `model`, `confidence`, `facts`, `services`: what kind of device it is (identify.ts), weighed from facts.
 * - `reported_by`, `reported_at`: a computer its own Aeneas app reports (hostsensors.ts, reportComputer).
 * - `read_error`, `read_error_since`: why the hub's last reading of a machine it signs in to got nothing (ssh's own last
 *   line), and since when it has failed; null again once a reading comes. Readings that stop otherwise only go stale,
 *   and nobody could tell a machine that was away from one that refused the hub's key (a NAS, 2026-11-26).
 * - `sign_in_tried_at`, `sign_in_repaired_at`, `sign_in_refused_at`, `sign_in_failed`, `sign_in_told_at`: the hub's
 *   own sign in with the password it keeps for a machine that turned its key away (machinesignin.ts, since 1.0.44):
 *   when it last tried (once an hour at most), when it last put its key back, when that password was turned away too
 *   (no more tries until a password is saved again), why the last try did not work, and when the owner was told
 *   about the trouble now going on (once per spell; cleared when a reading comes).
 * - `removed_at`: the owner removed it from Tech (tech.ts removeThing, since 2026-12-21); the entry holds only this.
 *   Its history, fix notes and snippets stay but bring no card back, a Proxmox host's list of guests and its own app's
 *   reports are dropped, and the mark goes once it is added again (hosts.json, a new check, or its app turned on).
 */

export const CATEGORIES = ["computer", "network", "printer", "camera", "other"] as const;
export type Category = (typeof CATEGORIES)[number];
export interface MachineInfo {
  os?: string;
  os_at?: string;
  vm_of?: string;
  vm_state?: string;
  /** What kind of device it is, only with decent confidence (identify.ts); null once asked and not sure. */
  category?: Category | null;
  /** The exact name it gives for itself where a service gives one plainly (a printer's make and model). */
  model?: string | null;
  confidence?: number;
  /** Short notes of what was seen ("port 445 (file sharing)"), for the assistant only; never shown in the apps. */
  facts?: string[];
  /** The well-known service ports that answered, when it was identified over the network. */
  services?: number[];
  ident_at?: string;
  /** The device whose Aeneas app reports this computer itself (PUT /devices/me/computer), and when it last did. */
  reported_by?: string;
  reported_at?: string;
  read_error?: string | null;
  read_error_since?: string | null;
  sign_in_tried_at?: string | null;
  sign_in_repaired_at?: string | null;
  sign_in_refused_at?: string | null;
  sign_in_failed?: string | null;
  sign_in_told_at?: string | null;
  removed_at?: string;
}

export function readMachineInfo(hub: Hub): Record<string, MachineInfo> {
  return readMachineInfoFile(hub.cfg.dataDir);
}

/** The same, by data folder (the assistant's tools have the config, not the hub). */
export function readMachineInfoFile(dataDir: string): Record<string, MachineInfo> {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dataDir, "machines-info.json"), "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, MachineInfo>) : {};
  } catch { return {}; }
}

function write(hub: Hub, all: Record<string, MachineInfo>): void {
  writeFile(hub.cfg.dataDir, all);
}

function writeFile(dataDir: string, all: Record<string, MachineInfo>): void {
  const p = path.join(dataDir, "machines-info.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * Merge what was learned about one machine; written only when something changed, so the file is not rewritten every
 * 10 minutes. A field given as undefined is left as it was.
 */
export function updateMachineInfo(hub: Hub, name: string, patch: Partial<MachineInfo>): void {
  const all = readMachineInfo(hub);
  const k = key(name);
  const before = all[k] ?? {};
  const next: MachineInfo = { ...before };
  for (const [f, v] of Object.entries(patch) as [keyof MachineInfo, unknown][]) if (v !== undefined) (next as Record<string, unknown>)[f] = v;
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  all[k] = next;
  write(hub, all);
}

/** `from`'s entry folds into `to`'s: what `to` has stays, what it lacks comes from `from`, and `from`'s goes. */
export function foldMachineInfo(hub: Hub, from: string, to: string): boolean {
  const all = readMachineInfo(hub);
  const was = all[key(from)];
  if (!was || key(from) === key(to)) return false;
  all[key(to)] = { ...was, ...(all[key(to)] ?? {}) };
  delete all[key(from)];
  write(hub, all);
  return true;
}

/** Removed from Tech: everything learned about it goes and only the mark stays. */
export function markRemoved(hub: Hub, name: string, at: string): void {
  const all = readMachineInfo(hub);
  all[key(name)] = { removed_at: at };
  write(hub, all);
}

/**
 * A guest its Proxmox host no longer lists (destroyed or moved away): what the host said of it goes (`vm_of`,
 * `vm_state` and the OS its guest agent gave); anything learned elsewhere stays. Returns whether it had an entry.
 */
export function forgetGuest(hub: Hub, name: string): boolean {
  const all = readMachineInfo(hub);
  const k = key(name);
  const was = all[k];
  if (!was?.vm_of) return false;
  const { vm_of: _of, vm_state: _state, os: _os, os_at: _at, ...rest } = was;
  if (Object.keys(rest).length) all[k] = rest;
  else delete all[k];
  write(hub, all);
  return true;
}

/** The names removed from Tech. */
export function removedNames(dataDir: string): Set<string> {
  return new Set(Object.entries(readMachineInfoFile(dataDir)).filter(([, i]) => !!i.removed_at).map(([n]) => n));
}

/** Added again: the removed marks of these names go (written only when one was there). */
export function clearRemoved(dataDir: string, names: string[]): void {
  const all = readMachineInfoFile(dataDir);
  let changed = false;
  for (const n of names) {
    const k = key(n);
    if (!all[k]?.removed_at) continue;
    delete all[k];
    changed = true;
  }
  if (changed) writeFile(dataDir, all);
}

/** The OS a machine reported; `os_at` moves only when the OS changed. */
export function setMachineOs(hub: Hub, name: string, os: string, at: string): void {
  if (readMachineInfo(hub)[key(name)]?.os === os) return;
  updateMachineInfo(hub, name, { os, os_at: at });
}

/** A machine refused the hub's SSH key (its authorized keys lost or changed), as ssh says it. */
export const KEY_REFUSED = /permission denied \((?:publickey|[^)]*publickey)|too many authentication failures|no supported authentication methods/i;

/**
 * ssh's refusal names the sign in methods the machine still offers: "Permission denied (publickey)" alone is a machine
 * that takes keys only (password sign in turned off, as on a Windows computer set to keys only), so no password, kept
 * or new, can put the hub's key back there (since 1.0.45).
 */
export function takesKeysOnly(error: string | null | undefined): boolean {
  const m = /permission denied \(([^)]*)\)/i.exec(error ?? "");
  if (!m) return false;
  const methods = m[1].split(",").map((x) => x.trim().toLowerCase());
  return methods.includes("publickey") && !methods.includes("password") && !methods.includes("keyboard-interactive");
}

/**
 * For the assistant: why the hub cannot read `host` now, with what fixes it when that is a refused key. Empty while
 * the hub reads it.
 */
export function readTroubleLine(info: MachineInfo | undefined, host: string): string {
  if (!info?.read_error) return "";
  const since = info.read_error_since ? ` since ${new Date(info.read_error_since).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  const said = `"${info.read_error.slice(0, 160)}"`;
  if (takesKeysOnly(info.read_error)) {
    const fix = info.os === "windows"
      ? `{{owner}} opens Aeneas on ${host}, Settings, This computer, and presses Let the hub sign in to this computer (it adds the hub's key from there, no password); without Aeneas there, the hub's key goes back into that account's authorized keys by hand (Tech, Add machine shows it under The hub can already sign in to it).`
      : `the hub's key goes back into that account's authorized keys by hand ({{owner}} finds it in Tech, Add machine, under The hub can already sign in to it).`;
    return `The hub has not been able to sign in to ${host}${since}: it refuses the hub's SSH key (${said}) and takes keys only, so no password helps and add_machine cannot fix it. Commands on ${host} fail the same way, so do not send any. This is the fix: ${fix}`;
  }
  if (KEY_REFUSED.test(info.read_error)) {
    const own = info.sign_in_refused_at ? ` The password the hub keeps for ${host} was turned away too, so the hub stopped trying it.`
      : info.sign_in_failed ? ` The hub's own sign in with the password it keeps for ${host} did not work: ${info.sign_in_failed}.` : "";
    return `The hub has not been able to sign in to ${host}${since}: it refuses the hub's SSH key (${said}). Commands on ${host} fail the same way, so do not send any.${own} ` +
      `This is the fix: add_machine with ${host}'s address and user (list_hosts) and the password manager item for that account (list_secrets); after {{owner}} approves, the hub signs in once with that password and puts its key back. ` +
      "If no item holds it, {{owner}} opens Tech, Add machine and types the password there once. A NAS (QNAP, Synology) can refuse a key that is still in place, when the link to its home folders goes missing; a password sign in brings it back, and add_machine does one.";
  }
  return `The hub has not been able to read ${host}${since}: ${said}.`;
}
