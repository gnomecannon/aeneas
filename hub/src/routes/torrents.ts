import { Hono, type Context } from "hono";
import type { Hub } from "../hub.js";
import { StoreError } from "../store.js";
import { readJsonObject } from "../http.js";
import { DEFAULT_ADDRESS } from "../torrents.js";

/**
 * Torrents (torrents.ts; CONTRACT.md, Tech: torrents). Module homelab: off, these answer 404 like every route of a
 * module that is off. The assistant's tools never get here (`/torrents` is closed to them, ai/api-guard.ts), and a
 * call the hub marks as theirs is refused here as well.
 */
function ownerOnly(c: Context): void {
  if (c.req.header("x-ea-origin") === "assistant") throw new StoreError(403, "Only you set up the torrent server or start a torrent, on one of your devices.");
}

export function torrentRoutes() {
  const r = new Hono<{ Variables: { hub: Hub; device_id?: string } }>();

  // The torrent server, and the machines it can be on (Linux or Mac, or the hub's own).
  r.get("/torrents/server", (c) => {
    ownerOnly(c);
    const t = c.get("hub").torrents;
    return c.json({ server: t.server(), machines: t.machines(), default_address: DEFAULT_ADDRESS });
  });
  r.put("/torrents/server", async (c) => {
    ownerOnly(c);
    return c.json({ server: c.get("hub").torrents.setServer(await readJsonObject(c)) });
  });
  r.delete("/torrents/server", (c) => {
    ownerOnly(c);
    return c.json({ server: c.get("hub").torrents.setServer({}) });
  });
  r.post("/torrents/server/check", async (c) => {
    ownerOnly(c);
    return c.json(await c.get("hub").torrents.check());
  });

  // A card under the assistant's reply: what it shows, then Start or Cancel (the owner's taps).
  r.get("/torrents/proposals/:id", async (c) => {
    const v = await c.get("hub").torrents.view(c.req.param("id"));
    if (!v) throw new StoreError(404, "This torrent card is not kept any more.");
    return c.json(v);
  });
  r.post("/torrents/proposals/:id/start", async (c) => {
    ownerOnly(c);
    return c.json(await c.get("hub").torrents.start(c.req.param("id")));
  });
  r.post("/torrents/proposals/:id/cancel", async (c) => {
    ownerOnly(c);
    return c.json(await c.get("hub").torrents.cancel(c.req.param("id")));
  });

  return r;
}
