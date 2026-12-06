/**
 * Whether a hub's torrent tools are offered (Machines on and a torrent server set, torrents.ts), asked by the
 * assistant's tools (ai/tools.ts) without importing the torrent service. Keyed by the hub's config object.
 */
const readiness = new WeakMap<object, () => boolean>();

export function setTorrentReadiness(cfg: object, ready: () => boolean): void { readiness.set(cfg, ready); }

export function torrentReady(cfg: object | null | undefined): boolean {
  if (!cfg) return false;
  try { return readiness.get(cfg)?.() ?? false; } catch { return false; }
}
