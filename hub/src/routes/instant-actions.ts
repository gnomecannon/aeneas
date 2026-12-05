import { Hono, type Context } from "hono";
import type { Hub } from "../hub.js";
import { StoreError } from "../store.js";
import { readJsonObject } from "../http.js";

/**
 * Instant actions (instant-actions.ts; CONTRACT.md, Tech: instant actions). Module homelab: off, these answer 404 like
 * every route of a module that is off; with host commands off (EA_AI_HOSTS=0), 409.
 */

/**
 * Approving, taking back and running are the owner's alone. The assistant's tools never get here (api-guard.ts closes
 * every write under /instant-actions to them), and a call the hub marks as theirs is refused here as well.
 */
function ownerOnly(c: Context): void {
  if (c.req.header("x-ea-origin") === "assistant") throw new StoreError(403, "Only you save, take back or run an instant action, on one of your devices.");
}

/** A body that may be left out (POST run): none is an empty object. */
async function optionalBody(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new StoreError(400, "invalid JSON body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new StoreError(400, "JSON body must be an object");
  return body as Record<string, unknown>;
}

export function instantActionRoutes() {
  const r = new Hono<{ Variables: { hub: Hub; device_id?: string } }>();

  r.get("/instant-actions/hosts", (c) => c.json({ hosts: c.get("hub").instant.hosts() }));

  r.post("/instant-actions/:id/approve", async (c) => {
    ownerOnly(c);
    const body = await readJsonObject(c);
    return c.json({ action: c.get("hub").instant.approve(c.req.param("id"), body, c.get("device_id")) });
  });

  r.post("/instant-actions/:id/unapprove", (c) => {
    ownerOnly(c);
    return c.json({ action: c.get("hub").instant.unapprove(c.req.param("id")) });
  });

  r.post("/instant-actions/:id/run", async (c) => {
    ownerOnly(c);
    const out = await c.get("hub").instant.run(c.req.param("id"), await optionalBody(c));
    return c.json({ run: out.run }, out.status);
  });

  r.get("/instant-actions/:id/runs", (c) => {
    const limit = Number(c.req.query("limit") ?? 10);
    return c.json({ runs: c.get("hub").instant.runs(c.req.param("id"), limit) });
  });

  r.get("/instant-actions/:id/runs/:run_id", async (c) => {
    const wait = Number(c.req.query("wait") ?? 0);
    return c.json({ run: await c.get("hub").instant.oneRun(c.req.param("id"), c.req.param("run_id"), wait) });
  });

  return r;
}
