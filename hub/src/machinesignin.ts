import type { Hub } from "./hub.js";
import type { Host } from "./ai/hosts.js";
import { StoreError } from "./store.js";
import { KEY_REFUSED, readMachineInfo, takesKeysOnly, updateMachineInfo, type MachineInfo } from "./machineinfo.js";
import { IDENTITY_CHANGED, knownHostKeys, setupMachineAccess, type SetupInput, type SetupResult } from "./machinesetup.js";
import { secretValue } from "./secrets.js";
import { errCode } from "./logsafe.js";

/**
 * The hub's own sign in to a machine that forgot its key (since 1.0.44). A QNAP keeps the link to its home folders on
 * a small memory disk that a restart empties, and makes it again only when someone signs in with a password; until
 * then it cannot find the account's authorized keys and turns the hub's key away, though the key is still there
 * (2026-12-04 and 2026-12-16, a week of no readings each time). So Add machine keeps the password it was given, sealed
 * with the hub's other sign-ins (connections.json `machine_sign_ins`, never in a backup, cut out of every command's
 * output like the hub's other secrets), and when that machine turns the key away the hub signs in with it once and
 * puts its key back, exactly as Add machine does: nothing else on the machine changes.
 *
 * The owner hears of it when it matters, and nothing in between:
 * - before: Add machine says, beside the password, that the hub keeps it and why; the machine's page says it does,
 *   with Forget password (Remove forgets it too);
 * - when the hub signs in by itself: a line in the machine's History and one alert (`machine`) saying what it did;
 * - when it cannot: one alert per spell, saying why and what fixes it, and the machine reads "can't sign in" in Tech
 *   until a reading comes.
 * Guards: at most one try an hour per machine; none after the kept password was turned away (a NAS that locks out an
 * address after failed sign ins is never pushed there) until a password is saved again; and the password goes only
 * to the machine whose host key the hub kept when it was added (a machine showing another one gets nothing). A
 * password from a password manager item is read fresh from the item when the password manager answers, so a password
 * changed there comes through; the kept copy serves while the password manager is signed out.
 */

export interface MachineSignIn { ssh: string; password: string; item?: string; saved_at: string }

/** An hour between the hub's own sign ins to one machine. */
export const RETRY_MS = 3600_000;

const key = (name: string) => name.trim().toLowerCase();

/** The sign in kept for a machine, if any. */
export function keptSignIn(hub: Pick<Hub, "connections">, name: string): MachineSignIn | null {
  try { return hub.connections.get().machine_sign_ins?.[key(name)] ?? null; } catch { return null; }
}

/** The names of the machines with a kept sign in. */
export function keptSignInNames(hub: Pick<Hub, "connections">): Set<string> {
  try { return new Set(Object.keys(hub.connections.get().machine_sign_ins ?? {})); } catch { return new Set(); }
}

/** Keep (or replace) a machine's sign in after Add machine worked with it; its trouble marks start over, and new trouble is told again. */
export function keepSignIn(hub: Pick<Hub, "connections" | "cfg">, name: string, ssh: string, password: string, item?: string, now = new Date()): void {
  if (!password) return;
  hub.connections.update((c) => {
    c.machine_sign_ins = { ...(c.machine_sign_ins ?? {}), [key(name)]: { ssh, password, ...(item ? { item } : {}), saved_at: now.toISOString() } };
  });
  updateMachineInfo(hub as Hub, name, { sign_in_refused_at: null, sign_in_failed: null, sign_in_tried_at: null, sign_in_told_at: null });
}

/** Forget password on a machine's page, and Remove: true when one was kept. */
export function forgetSignIn(hub: Pick<Hub, "connections">, name: string): boolean {
  if (!keptSignIn(hub, name)) return false;
  hub.connections.update((c) => {
    if (!c.machine_sign_ins) return;
    delete c.machine_sign_ins[key(name)];
    if (!Object.keys(c.machine_sign_ins).length) delete c.machine_sign_ins;
  });
  return true;
}

/**
 * The machines list saved whole (PUT /machines): a kept password goes with a machine that left the list or now has
 * another address, so it is never sent anywhere the owner did not add it with. Returns the names forgotten.
 */
export function forgetStaleSignIns(hub: Pick<Hub, "connections">, list: { name: string; ssh?: string }[]): string[] {
  let kept: Record<string, MachineSignIn>;
  try { kept = hub.connections.get().machine_sign_ins ?? {}; } catch { return []; }
  const stale = Object.entries(kept).filter(([name, k]) => list.find((m) => m.name.toLowerCase() === name)?.ssh !== k.ssh).map(([name]) => name);
  for (const name of stale) forgetSignIn(hub, name);
  return stale;
}

/** ssh's last line says the machine's identity changed (its host key is not the one known_hosts holds). */
export const HOST_KEY_CHANGED = /host key verification failed|remote host identification has changed/i;

/** Whether a read error is one of signing in (not a machine that is off or away). */
export function signInError(error: string | null | undefined): boolean {
  return !!error && (KEY_REFUSED.test(error) || HOST_KEY_CHANGED.test(error));
}

export { takesKeysOnly };

/**
 * What puts the hub's key back on a machine that takes keys only: on Windows, the Aeneas app's own button (it adds the
 * key from that computer, with no password); anywhere, the key by hand, which Add machine shows.
 */
function keysOnlyFix(name: string, os: string | undefined): string {
  const byHand = "put the hub's key back in that account's authorized keys by hand: Add machine shows it under The hub can already sign in to it.";
  return os === "windows"
    ? `On ${name}, open Aeneas, Settings, This computer, and press Let the hub sign in to this computer. Without Aeneas there, ${byHand}`
    : `${byHand.charAt(0).toUpperCase()}${byHand.slice(1)}`;
}

/**
 * The line Tech shows for a machine the hub cannot sign in to, and the alert's words: what is wrong and what fixes it.
 * Empty while the hub signs in (or the machine is only away).
 */
export function signInTrouble(name: string, info: MachineInfo | undefined, kept: boolean): string {
  if (!info || !signInError(info.read_error)) return "";
  if (HOST_KEY_CHANGED.test(info.read_error!)) {
    return `The hub can't sign in to ${name}: it no longer shows the identity (SSH host key) it had when it was added, so the hub stopped signing in. If you reinstalled it, add it again in Tech, Add machine.`;
  }
  if (takesKeysOnly(info.read_error)) {
    return `The hub can't sign in to ${name}: it turns the hub's key away and takes no passwords, so the hub can't put its key back by itself. ${keysOnlyFix(name, info.os)}`;
  }
  if (!kept) return `The hub can't sign in to ${name}: it turns the hub's key away. Add it again in Tech, Add machine, with its password. The hub then keeps the password sealed and fixes this by itself next time.`;
  if (info.sign_in_refused_at) return `The hub can't sign in to ${name}: it turns away the hub's key and the password the hub keeps for it. Add it again in Tech, Add machine, with its new password.`;
  if (info.sign_in_failed) {
    if (info.sign_in_failed === IDENTITY_CHANGED) return `The hub can't sign in to ${name}: it turns the hub's key away, and ${IDENTITY_CHANGED}. If you reinstalled it, add it again in Tech, Add machine.`;
    return `The hub can't sign in to ${name}: it turns the hub's key away, and signing in with the password the hub keeps did not work (${info.sign_in_failed}). The hub tries again every hour.`;
  }
  return `The hub can't sign in to ${name}: it turns the hub's key away. The hub is signing in with the password it keeps to put its key back.`;
}

/** What the hub did when a machine turned its key away. */
export type RepairOutcome = "repaired" | "no_password" | "keys_only" | "refused" | "failed" | "waiting" | "not_needed";

type Setup = (hub: Hub, input: SetupInput) => Promise<SetupResult>;
type ReadItem = (hub: Hub, item: string) => Promise<string>;

function tell(hub: Hub, name: string, title: string, state: "repaired" | "trouble", at: string): void {
  hub.bus.emit("notify", { id: `machine:${key(name)}:${state}:${at}`, kind: "machine", title, at, name, state });
}

/** The trouble alert, once per spell (cleared when a reading comes). */
function tellTrouble(hub: Hub, name: string, kept: boolean, at: string): void {
  const info = readMachineInfo(hub)[key(name)];
  if (info?.sign_in_told_at) return;
  const line = signInTrouble(name, info, kept);
  if (!line) return;
  tell(hub, name, line, "trouble", at);
  updateMachineInfo(hub, name, { sign_in_told_at: at });
}

/**
 * A machine the hub reads turned its key away (`error`, ssh's last line): sign in once with the password the hub
 * keeps for it and put the key back, or say why it cannot. Called by the readings every 10 minutes.
 */
/** For tests: the setup and item read to use, and the SSH port (always 22 on a real hub). */
export interface RepairDeps { setup?: Setup; readItem?: ReadItem; port?: number }

export async function repairSignIn(hub: Hub, host: Pick<Host, "name" | "target" | "local">, error: string, now = new Date(), deps: RepairDeps = {}): Promise<RepairOutcome> {
  const setup = deps.setup ?? setupMachineAccess;
  const readItem = deps.readItem ?? secretValue;
  const port = deps.port ?? 22;
  if (host.local || !signInError(error)) return "not_needed";
  const at = now.toISOString();
  const name = host.name;
  // The error is kept first, so what Tech shows and the alert say are about it.
  const was = readMachineInfo(hub)[key(name)];
  updateMachineInfo(hub, name, { read_error: error, read_error_since: was?.read_error_since ?? at });
  const kept = keptSignIn(hub, name);
  // A changed identity is never answered with the password.
  if (HOST_KEY_CHANGED.test(error)) { tellTrouble(hub, name, !!kept, at); return "failed"; }
  // Nor is a machine that takes keys only: no password would be accepted, so none is sent.
  if (takesKeysOnly(error)) { tellTrouble(hub, name, !!kept, at); return "keys_only"; }
  if (!kept) { tellTrouble(hub, name, false, at); return "no_password"; }
  const info = readMachineInfo(hub)[key(name)];
  if (info?.sign_in_refused_at) { tellTrouble(hub, name, true, at); return "refused"; }
  if (info?.sign_in_tried_at && now.getTime() - Date.parse(info.sign_in_tried_at) < RETRY_MS) return "waiting";
  updateMachineInfo(hub, name, { sign_in_tried_at: at });

  const cut = kept.ssh.lastIndexOf("@");
  const user = cut > 0 ? kept.ssh.slice(0, cut) : "";
  const address = cut > 0 ? kept.ssh.slice(cut + 1) : kept.ssh;
  let password = kept.password;
  if (kept.item) {
    try { const fresh = await readItem(hub, kept.item); if (fresh) password = fresh; } catch { /* signed out: the kept copy serves */ }
  }
  const trusted = await knownHostKeys(address, port);
  try {
    if (!user || !trusted.length) throw new StoreError(409, "the hub has no record of its identity (SSH host key), so it did not send the password");
    await setup(hub, { address, user, password, name, ...(port !== 22 ? { port } : {}), ...(kept.item ? { item: kept.item } : {}), trusted });
  } catch (e) {
    const status = e instanceof StoreError ? e.status : 0;
    const message = e instanceof Error ? e.message : String(e);
    if (status === 401) updateMachineInfo(hub, name, { sign_in_refused_at: at });
    else updateMachineInfo(hub, name, { sign_in_failed: (message.includes(IDENTITY_CHANGED) ? IDENTITY_CHANGED : message.replace(/^[^:]*:\s*/, "")).slice(0, 160) });
    console.warn(`[machines] the hub's own sign in with a kept password did not work: ${status === 401 ? "the password was turned away" : errCode(e)}`);
    tellTrouble(hub, name, true, at);
    return status === 401 ? "refused" : "failed";
  }
  // Setup kept the password again (fresh from the item, if it came from one) and cleared the marks: the hour starts now.
  updateMachineInfo(hub, name, { sign_in_repaired_at: at, sign_in_tried_at: at, sign_in_failed: null, sign_in_told_at: null });
  const what = `${name} turned the hub's key away, as some NAS boxes do after a restart. The hub signed in with the password it keeps for ${name} and put its key back.`;
  try { hub.store.create("journal", { host: key(name), at, what, risk: "low", outcome: "done", source: "hub" }); } catch (e) { console.error(`[machines] a History line was not written: ${errCode(e)}`); }
  tell(hub, name, what, "repaired", at);
  console.log("[machines] the hub signed in with a kept password and put its key back");
  return "repaired";
}

/** A reading came: the spell is over, and the next one is told again. */
export function signInWorks(hub: Hub, name: string, info: MachineInfo | undefined): void {
  if (!info?.sign_in_told_at && !info?.sign_in_failed && !info?.sign_in_tried_at) return;
  updateMachineInfo(hub, name, { sign_in_told_at: null, sign_in_failed: null, sign_in_tried_at: null });
}
