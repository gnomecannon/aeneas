/**
 * Torrents (CONTRACT.md, Tech: torrents; since 2026-12-05): a torrent the assistant found is shown as a card under its
 * reply, and only the owner's tap on Start adds it to their own Transmission (hub/src/torrents.ts). What the card says,
 * the same on every device: EACore's Torrents.swift words it the same, checked against test/torrent-cases.json.
 */

/** A started torrent as Transmission has it now. */
export interface TorrentProgress {
  /** metadata: a magnet link still getting its file list; removed: no longer in Transmission; unreachable: the torrent server did not answer. */
  state: "downloading" | "metadata" | "done" | "paused" | "checking" | "queued" | "error" | "removed" | "unreachable";
  /** 0 to 100, one decimal. */
  percent: number;
  /** Bytes it downloads in all (what was chosen of it). */
  size?: number;
  /** Bytes a second. */
  rate_down?: number;
  /** Seconds left, when Transmission can tell. */
  eta_s?: number;
  peers?: number;
  /** Transmission's words for its error, or why the server did not answer. */
  error?: string;
}

/** A card as the chat shows it (`GET /torrents/proposals/:id`). */
export interface TorrentProposalView {
  id: string;
  name: string;
  /** Bytes in all; null when the link does not say (a magnet link without a size). */
  size: number | null;
  /** How many files; null when the link does not say. */
  files: number | null;
  /** Where it came from: the host of a .torrent link, "the link you gave", the page it was found on, or "a magnet link from the assistant". */
  source: string;
  info_hash: string;
  /** The torrent server's machine. */
  machine: string;
  /** proposed (Start, Cancel), started (with progress), cancelled, expired (24 hours went by), failed (`error`; Try again, Cancel). */
  state: "proposed" | "started" | "cancelled" | "expired" | "failed";
  error?: string;
  progress?: TorrentProgress;
  expires_at: string;
}

/** What the chat keeps on the reply that showed torrents: each card's id, and how it ended once it did. */
export interface ChatTorrent { id: string; state?: "started" | "cancelled" }

export const TORRENT_TEXTS = {
  title: "Torrent",
  notStarted: "Nothing downloads until you tap Start.",
  cancelled: "Cancelled. Nothing was downloaded.",
  expired: "This card expired after 24 hours. Nothing was started.",
  goneStarted: "Started. This card is no longer kept.",
  gone: "This card is no longer kept. Nothing was started from it.",
  failed: "Not started.",
  sizeUnknown: "Size shown once it starts",
  from: "From",
  size: "Size",
  server: "Downloads on",
  /** The reply under which a card shows, when the reply itself did not say it plainly. */
  replyNote: "Nothing downloads until you tap Start on the card below.",
} as const;

export type TorrentButton = "start" | "cancel" | "retry";
export const TORRENT_BUTTONS: Record<TorrentButton, string> = { start: "Start", cancel: "Cancel", retry: "Try again" };

/** Bytes in words: 3.9 GB, 850 MB, 12 KB, 300 bytes (powers of 1000, as disks and downloads say them). */
export function torrentBytes(n: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB", "PB"];
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 999.5 && i < units.length - 1) { v /= 1000; i++; }
  if (i === 0) return `${Math.round(v)} ${Math.round(v) === 1 ? "byte" : "bytes"}`;
  const shown = v >= 99.95 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
  return `${shown} ${units[i]}`;
}

/** Seconds in words: under a minute, 12 minutes, 3 hours 10 minutes, 2 days. */
export function torrentDuration(s: number): string {
  const sec = Math.max(0, Math.round(s));
  if (sec < 60) return "under a minute";
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (sec < 3600) return plural(Math.round(sec / 60) === 60 ? 59 : Math.round(sec / 60), "minute");
  if (sec < 86400) {
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return m === 0 || m === 60 ? plural(m === 60 ? h + 1 : h, "hour") : `${plural(h, "hour")} ${plural(m, "minute")}`;
  }
  return plural(Math.round(sec / 86400), "day");
}

/** The card's size line: "3.9 GB", "3.9 GB in 12 files", or that it shows once it starts. */
export function torrentSizeLine(v: Pick<TorrentProposalView, "size" | "files">): string {
  if (v.size === null) return TORRENT_TEXTS.sizeUnknown;
  return v.files !== null && v.files > 1 ? `${torrentBytes(v.size)} in ${v.files} files` : torrentBytes(v.size);
}

/** A started torrent's line: "Downloading: 42% of 3.9 GB, 5.2 MB/s, about 12 minutes left." */
export function torrentProgressLine(p: TorrentProgress): string {
  const of = p.size ? ` of ${torrentBytes(p.size)}` : "";
  const pct = `${p.percent}%`;
  switch (p.state) {
    case "downloading": {
      const rate = p.rate_down ? `, ${torrentBytes(p.rate_down)}/s` : "";
      const left = p.eta_s === undefined ? "" : p.eta_s < 60 ? ", under a minute left" : `, about ${torrentDuration(p.eta_s)} left`;
      return `Downloading: ${pct}${of}${rate}${left}.`;
    }
    case "metadata": return "Getting the file list from people sharing it.";
    case "done": return p.size ? `Done: ${torrentBytes(p.size)} downloaded.` : "Done.";
    case "paused": return `Paused at ${pct}${of}.`;
    case "checking": return `Checking its files: ${pct}.`;
    case "queued": return `Waiting its turn: ${pct}${of}.`;
    case "error": return `Stopped by a problem: ${p.error ?? "Transmission reports an error."}`;
    case "removed": return "Not on the torrent server any more.";
    default: return p.error ?? "The torrent server is not answering.";
  }
}

/**
 * What a card shows: its line, whether its facts (name, size, source) show, its buttons, and the progress once
 * started. `view` null: the hub no longer keeps it (7 days), and the chat's `stored` end says how it ended.
 * `moving`: the card asks the hub again in a few seconds (while it downloads, checks or waits).
 */
export function torrentFace(view: TorrentProposalView | null, stored?: ChatTorrent["state"]): { line: string; error?: string; showFacts: boolean; buttons: TorrentButton[]; progress?: { percent: number; done: boolean }; moving: boolean } {
  if (!view) return { line: stored === "started" ? TORRENT_TEXTS.goneStarted : stored === "cancelled" ? TORRENT_TEXTS.cancelled : TORRENT_TEXTS.gone, showFacts: false, buttons: [], moving: false };
  switch (view.state) {
    case "proposed": return { line: TORRENT_TEXTS.notStarted, showFacts: true, buttons: ["start", "cancel"], moving: false };
    case "expired": return { line: TORRENT_TEXTS.expired, showFacts: true, buttons: [], moving: false };
    case "cancelled": return { line: TORRENT_TEXTS.cancelled, showFacts: true, buttons: [], moving: false };
    case "failed": return { line: TORRENT_TEXTS.failed, error: view.error ?? "Transmission did not take it.", showFacts: true, buttons: ["retry", "cancel"], moving: false };
    default: {
      const p = view.progress ?? { state: "unreachable" as const, percent: 0 };
      const live = p.state === "downloading" || p.state === "metadata" || p.state === "checking" || p.state === "queued";
      const bar = p.state === "removed" || p.state === "unreachable" || p.state === "metadata" ? undefined : { percent: p.percent, done: p.state === "done" };
      return { line: torrentProgressLine(p), showFacts: true, buttons: [], ...(bar ? { progress: bar } : {}), moving: live };
    }
  }
}
