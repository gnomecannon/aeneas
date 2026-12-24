import { Hono } from "hono";
import type { Hub } from "../hub.js";
import { StoreError } from "../store.js";
import { ackIncident, history, opsView, runCheck } from "../monitors.js";
import { hubBackupLines, type HubBackupLine } from "../backup.js";
import { proposeHubBackupFix, proposeMonitorFix, removeThing, thingsWithSignIns } from "../tech.js";
import { forgetSignIn } from "../machinesignin.js";

/** The hub's own backup lines, read at most once a minute: every open Ops screen asks every 30 s. */
const hubBackupCache = new WeakMap<Hub, { at: number; lines: Promise<HubBackupLine[]> }>();
function hubBackup(hub: Hub, now = Date.now()): Promise<HubBackupLine[]> {
  const c = hubBackupCache.get(hub);
  if (c && now - c.at < 60_000) return c.lines;
  const lines = hubBackupLines(hub.cfg).catch(() => []);
  hubBackupCache.set(hub, { at: now, lines });
  return lines;
}

/** Module 6 (Tech): the ops board with its things, on-demand checks, check history, fixes to propose and incident acknowledgement. */
export function opsRoutes() {
  const r = new Hono<{ Variables: { hub: Hub } }>();

  r.get("/ops", async (c) => c.json({ ...opsView(c.get("hub")), things: thingsWithSignIns(c.get("hub")), hub_backup: await hubBackup(c.get("hub")) }));

  /** This hub's own backup needs a look: the same kind of chat, read fresh rather than from the minute's cache. */
  r.post("/ops/hub-backup/propose", async (c) => {
    const hub = c.get("hub");
    const lines = await hubBackupLines(hub.cfg);
    hubBackupCache.delete(hub);
    return c.json(proposeHubBackupFix(hub, lines));
  });

  /** Remove at the bottom of a machine's or service's page: its checks, readings and Machines entry go (tech.ts). */
  r.post("/tech/things/:name/remove", (c) => c.json(removeThing(c.get("hub"), c.req.param("name"))));

  /** Forget password on a machine's page: the hub no longer keeps the password it was added with (machinesignin.ts). */
  r.post("/tech/things/:name/forget-password", (c) => {
    const name = c.req.param("name").trim().toLowerCase();
    return c.json({ name, forgotten: forgetSignIn(c.get("hub"), name) });
  });

  r.post("/monitors/:id/check", async (c) => c.json(await runCheck(c.get("hub"), c.req.param("id"))));

  /** A check that is down: the assistant finds the cause and proposes one fix to approve, in a chat (tech.ts). */
  r.post("/monitors/:id/propose", (c) => c.json(proposeMonitorFix(c.get("hub"), c.req.param("id"))));

  r.get("/monitors/:id/history", (c) => {
    const raw = c.req.query("hours") ?? "24";
    const hours = Number(raw);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 168) throw new StoreError(400, "hours must be a number above 0 and at most 168");
    return c.json(history(c.get("hub"), c.req.param("id"), hours));
  });

  r.post("/incidents/:id/ack", async (c) => {
    // The body is optional: no body acknowledges without a note; anything sent must be a JSON object.
    const raw = await c.req.text();
    let body: unknown = {};
    if (raw.trim()) { try { body = JSON.parse(raw); } catch { throw new StoreError(400, "invalid JSON body"); } }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new StoreError(400, "JSON body must be an object");
    return c.json(ackIncident(c.get("hub"), c.req.param("id"), body as { note?: unknown }));
  });

  return r;
}
