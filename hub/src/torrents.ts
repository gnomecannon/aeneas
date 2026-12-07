import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { nowIso, torrentBytes, torrentDuration, type TorrentProgress, type TorrentProposalView } from "@everythingapp/shared";
import type { Hub } from "./hub.js";
import { StoreError } from "./store.js";
import { commandEnv, findHost, sshArgs, type Host } from "./ai/hosts.js";
import { decode, fetchBytesViaTor, fetchPageSource, fetchPublicBytes, TorDown, webPrivate } from "./ai/web.js";
import { withoutTags } from "./imports/mail-text.js";
import { secretValue } from "./secrets.js";
import { errCode } from "./logsafe.js";
import { setTorrentReadiness } from "./torrent-ready.js";

/**
 * Torrents (CONTRACT.md, Tech: torrents; module homelab, since 2026-12-05): the assistant shows a torrent as a card
 * under its reply, and only the owner's tap on Start adds it to their own Transmission.
 *
 * - The torrent server is a Transmission the owner names in Settings, Machines: a Linux or Mac machine from Machines (or
 *   the hub's own), the address Transmission answers on there (its RPC address, or a socket path), and where its
 *   password is (a file on that machine, an item in the password manager, or none). The hub reaches it the way it runs
 *   any command there: ssh with the hub's key, then a fixed script that talks to Transmission with curl (TRANSMISSION_SH).
 *   A password in a file on that machine never leaves it; one from the password manager goes to the script on its input.
 * - The assistant's tools (ai/tools.ts): torrent_links (the torrent links on a page), start_torrent (a card) and
 *   torrent_status (what is downloading). None of them starts a download: Start on the card is the owner's, on routes
 *   the assistant's tools never reach (`/torrents` is closed to them, ai/api-guard.ts).
 * - A .torrent file is fetched by the hub, through Tor when web lookups go through Tor, read, and kept with the card,
 *   so Start adds exactly the torrent the card showed. A magnet link shows what the link itself says (its name, and
 *   its size when it gives one).
 * - Cards are kept in chats.sqlite with the chat (a wipe of a chat takes them too): one not started can be started for
 *   24 hours, and every card is deleted after 7 days. The hub's log gets counts only, never a name or a link.
 */

/** How long a card not started can still be started. */
export const PROPOSAL_HOURS = 24;
/** How long a card is kept at all (after that the chat says only how it ended). */
export const KEEP_DAYS = 7;
/** The largest .torrent file the hub fetches. */
export const TORRENT_FILE_BYTES = 8_000_000;
/** The most links torrent_links gives back. */
const LINKS_MAX = 40;

export interface TorrentServer {
  /** A machine in Machines, Linux or Mac, or the hub's own. */
  machine: string;
  /** Where Transmission answers, as that machine reaches it: its RPC address, or a socket path (starting with /). */
  address: string;
  /** Transmission's user name; empty for none. */
  user: string;
  /** The password, in a file on that machine (an absolute path, or one starting with ~/). */
  password_file?: string;
  /** The password, as an item in the password manager. */
  password_item?: string;
}

/** The default RPC address of Transmission on the machine it runs on. */
export const DEFAULT_ADDRESS = "http://127.0.0.1:9091/transmission/rpc";

/**
 * Talks to Transmission's RPC with curl, on the machine it runs on. Arguments: address (an RPC address, or a socket
 * path), user, password file (or empty), time limit in seconds. Input: one line with the Basic sign-in (base64 of
 * user:password) or an empty one, then the request. Output: Transmission's answer, then `EA-TORRENT http <code>`; or
 * only `EA-TORRENT <why>` when it did not get that far (no-curl, no-socket, no-password-file, no-temp, no-answer).
 * Transmission asks for its session id first (an answer 409 carries it); the script asks once, then sends the request.
 * The password is read here and goes to curl as a header on its input, never on a command line.
 */
export const TRANSMISSION_SH = `addr=$1 user=$2 pwfile=$3 limit=$4
command -v curl >/dev/null 2>&1 || { echo "EA-TORRENT no-curl"; exit 0; }
IFS= read -r auth || auth=
case $addr in
  /*) [ -S "$addr" ] || { echo "EA-TORRENT no-socket"; exit 0; }
      set -- --unix-socket "$addr" http://localhost/transmission/rpc ;;
  *) set -- "$addr" ;;
esac
if [ -n "$pwfile" ]; then
  case $pwfile in "~/"*) pwfile=$HOME/\${pwfile#??} ;; esac
  [ -r "$pwfile" ] || { echo "EA-TORRENT no-password-file"; exit 0; }
  auth=$(printf '%s:%s' "$user" "$(cat "$pwfile")" | base64 | tr -d '\\n')
fi
tmp=$(mktemp -d "\${TMPDIR:-/tmp}/ea-torrent.XXXXXX") || { echo "EA-TORRENT no-temp"; exit 0; }
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/body"
sid=
conf() {
  if [ -n "$auth" ]; then printf 'header = "Authorization: Basic %s"\\n' "$auth"; fi
  if [ -n "$sid" ]; then printf 'header = "X-Transmission-Session-Id: %s"\\n' "$sid"; fi
}
code=$(conf | curl -s --max-time 15 -K - -o /dev/null -D "$tmp/head" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary '{"method":"session-get","arguments":{"fields":["version"]}}' "$@")
case $code in
  409) sid=$(tr -d '\\r' < "$tmp/head" | sed -n 's/^[Xx]-[Tt]ransmission-[Ss]ession-[Ii]d:[[:space:]]*//p' | head -n 1) ;;
  200) ;;
  000) echo "EA-TORRENT no-answer"; exit 0 ;;
  *) echo "EA-TORRENT http $code"; exit 0 ;;
esac
conf | curl -s --max-time "$limit" -K - -H 'Content-Type: application/json' --data-binary @"$tmp/body" -w '\\nEA-TORRENT http %{http_code}\\n' "$@"
`;

/** Runs TRANSMISSION_SH on a machine with these arguments and input; tests swap in their own. */
export type TorrentRunner = (host: Host, args: string[], input: string, timeoutS: number) => Promise<{ code: number | null; out: string }>;

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The script on the hub's own machine with sh, else over ssh with the hub's key (as every command the hub runs there). */
export const scriptRunner: TorrentRunner = (host, args, input, timeoutS) => new Promise((resolve) => {
  const file = host.local ? "sh" : "ssh";
  const argv = host.local ? ["-c", TRANSMISSION_SH, "ea-torrent", ...args] : [...sshArgs(host), `sh -c ${shq(TRANSMISSION_SH)} ea-torrent ${args.map(shq).join(" ")}`];
  const child = spawn(file, argv, { stdio: ["pipe", "pipe", "pipe"], env: commandEnv(), windowsHide: true });
  let out = "";
  let done = false;
  const finish = (code: number | null) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out }); };
  const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } finish(null); }, timeoutS * 1000);
  child.stdout.on("data", (b: Buffer) => { out += b.toString("utf8"); if (out.length > 4_000_000) { out = ""; try { child.kill("SIGKILL"); } catch { /* gone */ } } });
  child.stderr.on("data", () => {});
  child.on("error", () => finish(null));
  child.on("close", (code) => finish(code));
  child.stdin.on("error", () => {});
  child.stdin.end(input);
});

// ---------- reading torrents ----------

type BValue = number | Buffer | BValue[] | BDict;
interface BDict { map: Map<string, BValue>; /** Where each key's value starts and ends in the source. */ spans: Map<string, [number, number]> }

/** A bencoded value from `b` at `i`: [value, where it ends]. Throws on anything malformed or deeper than 64 levels. */
export function bdecode(b: Buffer, i = 0, depth = 0): [BValue, number] {
  if (depth > 64) throw new Error("nested too deep");
  const c = b[i];
  if (c === 0x69) { // i<digits>e
    const end = b.indexOf(0x65, i + 1);
    if (end < 0) throw new Error("integer not closed");
    const s = b.subarray(i + 1, end).toString("latin1");
    if (!/^-?\d{1,18}$/.test(s)) throw new Error("not an integer");
    return [Number(s), end + 1];
  }
  if (c >= 0x30 && c <= 0x39) { // <length>:<bytes>
    const colon = b.indexOf(0x3a, i);
    if (colon < 0 || colon - i > 12) throw new Error("string length not closed");
    const n = Number(b.subarray(i, colon).toString("latin1"));
    if (!Number.isSafeInteger(n) || colon + 1 + n > b.length) throw new Error("string runs past the end");
    return [b.subarray(colon + 1, colon + 1 + n), colon + 1 + n];
  }
  if (c === 0x6c) { // l...e
    const list: BValue[] = [];
    let j = i + 1;
    while (b[j] !== 0x65) {
      if (j >= b.length) throw new Error("list not closed");
      const [v, next] = bdecode(b, j, depth + 1);
      list.push(v);
      j = next;
    }
    return [list, j + 1];
  }
  if (c === 0x64) { // d...e
    const dict: BDict = { map: new Map(), spans: new Map() };
    let j = i + 1;
    while (b[j] !== 0x65) {
      if (j >= b.length) throw new Error("dictionary not closed");
      const [k, afterKey] = bdecode(b, j, depth + 1);
      if (!Buffer.isBuffer(k)) throw new Error("a key is not a string");
      const [v, next] = bdecode(b, afterKey, depth + 1);
      const key = k.toString("utf8");
      dict.map.set(key, v);
      dict.spans.set(key, [afterKey, next]);
      j = next;
    }
    return [dict, j + 1];
  }
  throw new Error("not bencode");
}

const isDict = (v: BValue | undefined): v is BDict => !!v && typeof v === "object" && !Buffer.isBuffer(v) && !Array.isArray(v);

/** A name as the card shows it: no control, direction or zero-width characters, at most 200 characters. */
export function cleanName(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

export interface TorrentFacts { name: string; info_hash: string; size: number | null; files: number | null }

/** What a .torrent file holds: its name, v1 info hash, total size and number of files. Throws when it is not one. */
export function readTorrentFile(bytes: Buffer): TorrentFacts {
  let top: BValue;
  try { [top] = bdecode(bytes); } catch { throw new StoreError(422, "That link did not give a torrent file."); }
  if (!isDict(top)) throw new StoreError(422, "That link did not give a torrent file.");
  const info = top.map.get("info");
  const span = top.spans.get("info");
  if (!isDict(info) || !span) throw new StoreError(422, "That torrent file has no description of its files.");
  if (!Buffer.isBuffer(info.map.get("pieces"))) throw new StoreError(422, "That torrent only works with newer clients (BitTorrent v2), which Transmission cannot download yet. Look for the v1 or hybrid torrent.");
  const rawName = info.map.get("name.utf-8") ?? info.map.get("name");
  const name = cleanName(Buffer.isBuffer(rawName) ? rawName.toString("utf8") : "") || "Unnamed torrent";
  let size: number | null = null;
  let files: number | null = null;
  const len = info.map.get("length");
  const list = info.map.get("files");
  if (typeof len === "number" && len >= 0) { size = len; files = 1; }
  else if (Array.isArray(list)) {
    size = 0; files = 0;
    for (const f of list) {
      const l = isDict(f) ? f.map.get("length") : undefined;
      if (typeof l !== "number" || l < 0) { size = null; files = null; break; }
      size += l; files += 1;
    }
  }
  const info_hash = crypto.createHash("sha1").update(bytes.subarray(span[0], span[1])).digest("hex");
  return { name, info_hash, size, files };
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Hex(s: string): string | null {
  let bits = 0, value = 0, out = "";
  for (const ch of s.toUpperCase()) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { out += ((value >>> (bits - 8)) & 0xff).toString(16).padStart(2, "0"); bits -= 8; }
  }
  return out.length === 40 ? out : null;
}

/** What a magnet link says: its v1 info hash, name (dn) and size (xl, when it gives one). Throws when it has no v1 hash. */
export function readMagnet(link: string): TorrentFacts {
  if (link.length > 8000) throw new StoreError(422, "That magnet link is too long.");
  if (!/^magnet:\?/i.test(link)) throw new StoreError(422, "That is not a magnet link.");
  const params = new URLSearchParams(link.slice(link.indexOf("?") + 1));
  let hash: string | null = null;
  for (const xt of params.getAll("xt")) {
    const m = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(xt.trim());
    if (!m) continue;
    hash = m[1].length === 40 ? m[1].toLowerCase() : base32Hex(m[1]);
    if (hash) break;
  }
  if (!hash) throw new StoreError(422, params.getAll("xt").some((x) => /^urn:btmh:/i.test(x)) ? "That magnet link is for BitTorrent v2 only, which Transmission cannot download yet." : "That magnet link has no torrent hash in it.");
  const xl = Number(params.get("xl") ?? "");
  return { name: cleanName(params.get("dn") ?? "") || `Torrent ${hash.slice(0, 8)}`, info_hash: hash, size: Number.isSafeInteger(xl) && xl > 0 ? xl : null, files: null };
}

/** The torrent links on a page: links to .torrent files and magnet links, with their text, at most LINKS_MAX. */
export function torrentLinksIn(html: string, base: string): { text: string; link: string }[] {
  const out: { text: string; link: string }[] = [];
  const seen = new Set<string>();
  const lower = html.toLowerCase();
  let at = 0;
  while (out.length < LINKS_MAX) {
    const a = lower.indexOf("<a", at);
    if (a < 0) break;
    const gt = lower.indexOf(">", a);
    if (gt < 0) break;
    at = gt + 1;
    if (!/[\s/]/.test(lower[a + 2] ?? "")) continue;
    const tag = html.slice(a, Math.min(gt, a + 4000));
    const m = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
    if (!m) continue;
    const href = decode((m[1] ?? m[2] ?? m[3] ?? "").trim());
    let link: string;
    if (/^magnet:\?/i.test(href)) link = href;
    else {
      try { const u = new URL(href, base); if (!/^https?:$/.test(u.protocol) || !/\.torrent$/i.test(u.pathname)) continue; u.hash = ""; link = u.toString(); } catch { continue; }
    }
    if (seen.has(link)) continue;
    seen.add(link);
    const close = lower.indexOf("</a", at);
    const inner = close < 0 ? "" : html.slice(at, Math.min(close, at + 2000));
    let text = cleanName(decode(withoutTags(inner, " "))).slice(0, 120);
    if (!text) text = /^magnet:/i.test(link) ? readMagnetName(link) : decodeURIComponent(new URL(link).pathname.split("/").pop() ?? "");
    out.push({ text, link });
  }
  return out;
}
const readMagnetName = (link: string) => { try { return readMagnet(link).name; } catch { return "magnet link"; } };

// ---------- the torrent server ----------

interface Row {
  id: string; session_id: string; state: "proposed" | "started" | "cancelled" | "failed"; made_at: string; expires_at: string;
  link: string; name: string; size: number | null; files: number | null; info_hash: string; source: string; machine: string;
  metainfo: string | null; error: string | null; started_at: string | null;
}

const STATUS_FIELDS = ["id", "name", "hashString", "status", "percentDone", "sizeWhenDone", "totalSize", "rateDownload", "eta", "error", "errorString", "peersConnected", "metadataPercentComplete", "addedDate", "doneDate", "isFinished"];

interface TorrentRow {
  name?: string; hashString?: string; status?: number; percentDone?: number; sizeWhenDone?: number; totalSize?: number; rateDownload?: number; eta?: number;
  error?: number; errorString?: string; peersConnected?: number; metadataPercentComplete?: number; addedDate?: number; doneDate?: number;
}

/** A torrent in Transmission as a card or the assistant says it. */
export function progressOf(t: TorrentRow): TorrentProgress {
  const percent = Math.max(0, Math.min(100, Math.floor((t.percentDone ?? 0) * 1000) / 10));
  const base = { percent, ...(t.sizeWhenDone ? { size: t.sizeWhenDone } : {}), ...(t.peersConnected ? { peers: t.peersConnected } : {}) };
  if (t.error) return { ...base, state: "error", error: cleanName(t.errorString ?? "") || "Transmission reports an error." };
  if ((t.percentDone ?? 0) >= 1) return { ...base, state: "done" };
  switch (t.status) {
    case 0: return { ...base, state: "paused" };
    case 1: case 2: return { ...base, state: "checking" };
    case 3: case 5: return { ...base, state: "queued" };
    default: {
      if ((t.metadataPercentComplete ?? 1) < 1) return { ...base, state: "metadata" };
      return { ...base, state: "downloading", ...(t.rateDownload ? { rate_down: t.rateDownload } : {}), ...(typeof t.eta === "number" && t.eta >= 0 ? { eta_s: t.eta } : {}) };
    }
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/;

export class Torrents {
  runner: TorrentRunner = scriptRunner;
  /**
   * How a .torrent file is fetched: through Tor when web lookups go through Tor, else straight from the hub when the
   * owner chose that (EA_WEB_WITHOUT_TOR), https only, public addresses only. Null: not a 2xx answer within the limits.
   * Tests swap it.
   */
  fetchFile = async (url: string): Promise<Buffer | null> => {
    const cfg = this.hub.cfg;
    if (!webPrivate(cfg)) throw new StoreError(409, "The hub fetches .torrent files only through Tor, and Tor is not set up on the hub. Ask for a magnet link instead.");
    return cfg.torSocks ? fetchBytesViaTor(url, cfg.torSocks, 60_000, TORRENT_FILE_BYTES) : fetchPublicBytes(url, 30_000, TORRENT_FILE_BYTES);
  };
  /** How a page is read for its links (as read_web_page reads one). Tests swap it. */
  fetchSource = (url: string): Promise<{ body: string; type: string; finalUrl: string }> => {
    const cfg = this.hub.cfg;
    if (!webPrivate(cfg)) throw new StoreError(409, "Web lookups go only through Tor, and Tor is not set up on the hub. Ask for the link instead.");
    return fetchPageSource(url, 20_000, cfg.torSocks, cfg.webWithoutTor);
  };
  /** Links torrent_links found, per chat: the page each came from, for the card's From line. */
  private found = new Map<string, { at: number; links: Map<string, string> }>();
  /** Cards whose Start is on its way to Transmission: a second Start and Cancel wait for its answer. */
  private starting = new Set<string>();

  constructor(private readonly hubOf: () => Hub) {}
  private get hub(): Hub { return this.hubOf(); }

  install(): void { setTorrentReadiness(this.hub.cfg, () => this.ready()); }

  private file(): string { return path.join(this.hub.cfg.dataDir, "torrent-server.json"); }

  /** The torrent server, or null when none is set. */
  server(): TorrentServer | null {
    try {
      const v = JSON.parse(fs.readFileSync(this.file(), "utf8")) as TorrentServer;
      return v && typeof v.machine === "string" && typeof v.address === "string" ? v : null;
    } catch { return null; }
  }

  /** Whether the assistant's torrent tools are offered: Machines on and a torrent server set. */
  ready(): boolean { return this.hub.modules.on("homelab") && !!this.server(); }

  /** The machines a torrent server can be on: Linux or Mac, not a helped person's computer. */
  machines(): string[] {
    return this.hub.ai.hosts.hosts().filter((h) => h.os !== "windows" && !h.helper).map((h) => h.name);
  }

  /** Set the torrent server (`PUT /torrents/server`), checked; null or no machine takes it away. */
  setServer(body: Record<string, unknown>): TorrentServer | null {
    const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const machine = str(body.machine).toLowerCase();
    if (!machine) { fs.rmSync(this.file(), { force: true }); return null; }
    const host = findHost(this.hub.ai.hosts.hosts(), machine);
    if (!host) throw new StoreError(422, `${machine} is not one of your machines. Add it in Settings, Machines first.`);
    if (host.os === "windows" || host.helper) throw new StoreError(422, `${host.name} runs Windows. The torrent server has to be a Linux or Mac machine, or the hub's own.`);
    const address = str(body.address) || DEFAULT_ADDRESS;
    if (address.length > 300 || CONTROL.test(address)) throw new StoreError(422, "The address is too long or has characters it cannot have.");
    if (!address.startsWith("/")) {
      let u: URL;
      try { u = new URL(address); } catch { throw new StoreError(422, `The address is an RPC address like ${DEFAULT_ADDRESS}, or a socket path starting with /.`); }
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new StoreError(422, "The address starts with http:// or https://, or is a socket path starting with /.");
    }
    const user = str(body.user);
    if (user.length > 100 || CONTROL.test(user) || user.includes(":")) throw new StoreError(422, "The user name is at most 100 characters, with no colon.");
    const passwordFile = str(body.password_file);
    const passwordItem = str(body.password_item);
    if (passwordFile && passwordItem) throw new StoreError(422, "Give the password one way: a file on that machine, or an item in your password manager.");
    if (passwordFile && (passwordFile.length > 300 || CONTROL.test(passwordFile) || !(passwordFile.startsWith("/") || passwordFile.startsWith("~/")))) throw new StoreError(422, "The password file is a full path on that machine, starting with / or ~/.");
    if (passwordItem && (passwordItem.length > 200 || CONTROL.test(passwordItem))) throw new StoreError(422, "The password manager item's name is at most 200 characters.");
    const server: TorrentServer = { machine: host.name, address, user, ...(passwordFile ? { password_file: passwordFile } : {}), ...(passwordItem ? { password_item: passwordItem } : {}) };
    const tmp = `${this.file()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(server, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file());
    return server;
  }

  /** One request to Transmission: its `arguments`. Throws a StoreError in words the owner and the assistant can use. */
  async rpc(method: string, args: Record<string, unknown>, timeoutS = 30): Promise<Record<string, unknown>> {
    const server = this.server();
    if (!server) throw new StoreError(409, "No torrent server is set up. Name one in Settings, Torrent server, next to Machines.");
    const host = findHost(this.hub.ai.hosts.hosts(), server.machine);
    if (!host) throw new StoreError(409, `The torrent server's machine, ${server.machine}, is no longer in Machines.`);
    let auth = "";
    if (server.password_item) {
      let pw: string;
      try { pw = await secretValue(this.hub, server.password_item); } catch (e) { throw new StoreError(409, `The password manager did not give Transmission's password: ${(e as Error).message}`); }
      auth = Buffer.from(`${server.user}:${pw}`).toString("base64");
    }
    const input = `${auth}\n${JSON.stringify({ method, arguments: args })}`;
    const r = await this.runner(host, [server.address, server.user, server.password_file ?? "", String(timeoutS)], input, timeoutS + 25);
    const lines = r.out.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
    const mark = /^EA-TORRENT (.*)$/.exec(lines[lines.length - 1] ?? "");
    const where = `on ${host.name}`;
    if (!mark) {
      if (r.code === null) throw new StoreError(504, `Transmission ${where} did not answer in time.`);
      throw new StoreError(502, host.local ? "The hub could not run its Transmission check." : `The hub could not reach ${host.name} over SSH.`);
    }
    const why = mark[1];
    if (why === "no-curl") throw new StoreError(502, `${host.name} has no curl, which the hub uses to talk to Transmission there. Install curl on it.`);
    if (why === "no-socket") throw new StoreError(503, `The torrent server ${where} is not there: ${server.address} is missing. If it was erased or switched off, it stays gone until it is set up again.`);
    if (why === "no-password-file") throw new StoreError(503, `Transmission's password file ${where} is not there (${server.password_file}). If the torrent server was erased, it stays gone until it is set up again.`);
    if (why === "no-answer") throw new StoreError(503, `Transmission is not answering ${where} at ${server.address}.`);
    if (why === "no-temp") throw new StoreError(502, `${host.name} could not make a temporary folder.`);
    const http = /^http (\d{3})$/.exec(why);
    const code = http ? Number(http[1]) : 0;
    if (code === 401) throw new StoreError(502, `Transmission ${where} refused the user name or password.`);
    if (code === 403) throw new StoreError(502, `Transmission ${where} refused the hub (its RPC whitelist).`);
    if (code === 0) throw new StoreError(503, `Transmission is not answering ${where} at ${server.address}.`);
    if (code !== 200) throw new StoreError(502, `Transmission ${where} answered ${code}.`);
    let body: { result?: unknown; arguments?: unknown };
    try { body = JSON.parse(lines.slice(0, -1).join("\n")) as typeof body; } catch { throw new StoreError(502, `Transmission ${where} gave an answer the hub could not read.`); }
    if (body.result !== "success") throw new StoreError(502, `Transmission ${where} said: ${cleanName(String(body.result ?? "no result")).slice(0, 160)}.`);
    return body.arguments && typeof body.arguments === "object" ? body.arguments as Record<string, unknown> : {};
  }

  /** Check (`POST /torrents/server/check`): Transmission's version, or why it did not answer. */
  async check(): Promise<{ version: string }> {
    const a = await this.rpc("session-get", { fields: ["version"] }, 20);
    return { version: cleanName(String(a.version ?? "")) || "unknown" };
  }

  /** The torrents in Transmission with these info hashes (all when `hashes` is left out). */
  private async torrents(hashes?: string[]): Promise<TorrentRow[]> {
    const a = await this.rpc("torrent-get", { ...(hashes ? { ids: hashes } : {}), fields: STATUS_FIELDS }, 30);
    return Array.isArray(a.torrents) ? a.torrents as TorrentRow[] : [];
  }

  /** torrent_status: what Transmission has, newest first (at most 15), as the assistant says it. */
  async status(): Promise<{ machine: string; torrents: { name: string; state: string; percent: number; size?: string; speed?: string; time_left?: string; error?: string }[]; more?: number }> {
    const all = (await this.torrents()).sort((a, b) => (b.addedDate ?? 0) - (a.addedDate ?? 0));
    const shown = all.slice(0, 15).map((t) => {
      const p = progressOf(t);
      return {
        name: cleanName(t.name ?? "") || "Unnamed torrent", state: STATE_WORDS[p.state], percent: p.percent,
        ...(p.size ? { size: torrentBytes(p.size) } : {}), ...(p.rate_down ? { speed: `${torrentBytes(p.rate_down)}/s` } : {}),
        ...(p.eta_s !== undefined ? { time_left: torrentDuration(p.eta_s) } : {}), ...(p.error ? { error: p.error } : {}),
      };
    });
    return { machine: this.server()?.machine ?? "", torrents: shown, ...(all.length > shown.length ? { more: all.length - shown.length } : {}) };
  }

  /** torrent_links: the torrent links on a public page, read the way read_web_page reads one (through Tor). */
  async links(sessionId: string, page: string): Promise<{ page: string; title: string; links: { text: string; link: string }[] }> {
    const r = await this.fetchSource(page);
    if (!/html|xml/i.test(r.type)) throw new StoreError(422, "That is not a web page.");
    const links = torrentLinksIn(r.body, r.finalUrl);
    const title = cleanName(decode(/<title[^>]*>([^<]{0,300})/i.exec(r.body)?.[1] ?? ""));
    const host = new URL(r.finalUrl).hostname;
    const now = Date.now();
    for (const [k, v] of this.found) if (now - v.at > 6 * 3600_000) this.found.delete(k);
    const kept = this.found.get(sessionId) ?? { at: now, links: new Map<string, string>() };
    kept.at = now;
    for (const l of links) if (kept.links.size < 400) kept.links.set(l.link, host);
    this.found.set(sessionId, kept);
    return { page: r.finalUrl, title, links };
  }

  private purge(now = new Date()): void {
    try { this.hub.chatDb.prepare("DELETE FROM torrent_proposals WHERE made_at <= ?").run(new Date(now.getTime() - KEEP_DAYS * 86400_000).toISOString()); } catch { /* closed */ }
  }

  /**
   * start_torrent: read the torrent (fetch a .torrent file, or read a magnet link), check the torrent server answers
   * and does not have it already, and keep a card for the owner's Start. Starts nothing.
   */
  async propose(link: string, turn: { sessionId: string; ownerText: string }, now = new Date()): Promise<{ id: string; name: string; size: number | null; files: number | null; source: string } | { already: true; name: string; state: string; percent: number }> {
    this.purge(now);
    const server = this.server();
    if (!server) throw new StoreError(409, "No torrent server is set up. Name one in Settings, Torrent server, next to Machines.");
    const given = link.trim();
    if (!given) throw new StoreError(422, "link is a magnet link or the https address of a .torrent file.");
    let facts: TorrentFacts;
    let metainfo: string | null = null;
    let source: string;
    const owner = turn.ownerText.toLowerCase();
    if (/^magnet:/i.test(given)) {
      facts = readMagnet(given);
      const page = this.found.get(turn.sessionId)?.links.get(given);
      const b32 = /urn:btih:([a-z2-7]{32})\b/i.exec(given)?.[1]?.toLowerCase();
      source = owner.includes(facts.info_hash) || (b32 && owner.includes(b32)) || owner.includes(given.toLowerCase()) ? "the link you gave" : page ? page : "a magnet link from the assistant";
    } else {
      let u: URL;
      try { u = new URL(given); } catch { throw new StoreError(422, "link is a magnet link or the https address of a .torrent file."); }
      if (u.protocol !== "https:") throw new StoreError(422, "The hub fetches .torrent files only over https. Look for the https link.");
      let bytes: Buffer | null;
      try {
        bytes = await this.fetchFile(u.toString());
      } catch (e) {
        if (e instanceof StoreError) throw e;
        if (e instanceof TorDown) throw new StoreError(503, "Tor is not answering on the hub, so the torrent file could not be fetched. Try again in a minute.");
        throw new StoreError(502, "The torrent file could not be fetched.");
      }
      if (!bytes) throw new StoreError(502, "That link did not give a torrent file (it was missing, too large, or not https all the way).");
      facts = readTorrentFile(bytes);
      metainfo = bytes.toString("base64");
      source = u.hostname;
    }
    // The server answers, and does not have it yet: fail closed before a card is shown.
    const have = (await this.torrents([facts.info_hash])).find((t) => (t.hashString ?? "").toLowerCase() === facts.info_hash);
    if (have) {
      const p = progressOf(have);
      return { already: true, name: cleanName(have.name ?? "") || facts.name, state: STATE_WORDS[p.state], percent: p.percent };
    }
    const id = crypto.randomBytes(12).toString("hex");
    const expires = new Date(now.getTime() + PROPOSAL_HOURS * 3600_000).toISOString();
    this.hub.chatDb.prepare("INSERT INTO torrent_proposals (id, session_id, state, made_at, expires_at, link, name, size, files, info_hash, source, machine, metainfo) VALUES (?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, turn.sessionId, now.toISOString(), expires, given, facts.name, facts.size, facts.files, facts.info_hash, source, server.machine, metainfo);
    console.log("[torrents] 1 torrent shown in a chat");
    return { id, name: facts.name, size: facts.size, files: facts.files, source };
  }

  private row(id: string): Row | undefined {
    this.purge();
    return this.hub.chatDb.prepare("SELECT * FROM torrent_proposals WHERE id = ?").get(id) as Row | undefined;
  }

  /** A card (`GET /torrents/proposals/:id`), with live progress once started; null when it is not kept. */
  async view(id: string, now = new Date()): Promise<TorrentProposalView | null> {
    const r = this.row(id);
    if (!r) return null;
    const state: TorrentProposalView["state"] = r.state === "proposed" && r.expires_at <= now.toISOString() ? "expired" : r.state;
    const v: TorrentProposalView = { id: r.id, name: r.name, size: r.size, files: r.files, source: r.source, info_hash: r.info_hash, machine: r.machine, state, ...(r.error ? { error: r.error } : {}), expires_at: r.expires_at };
    if (r.state === "started") {
      try {
        const t = (await this.torrents([r.info_hash])).find((x) => (x.hashString ?? "").toLowerCase() === r.info_hash);
        v.progress = t ? progressOf(t) : { state: "removed", percent: 0 };
        if (t?.name && v.name.startsWith("Torrent ") && !r.metainfo) v.name = cleanName(t.name) || v.name;
      } catch (e) {
        v.progress = { state: "unreachable", percent: 0, error: (e as Error).message };
      }
    }
    return v;
  }

  private needed(id: string): Row {
    const r = this.row(id);
    if (!r) throw new StoreError(404, "This torrent card is not kept any more. Nothing was started from it.");
    return r;
  }

  private setState(r: Row, state: Row["state"], error: string | null = null): void {
    this.hub.chatDb.prepare("UPDATE torrent_proposals SET state = ?, error = ?, started_at = CASE WHEN ? = 'started' THEN ? ELSE started_at END WHERE id = ?").run(state, error, state, nowIso(), r.id);
    if (state !== "started" && state !== "cancelled") return;
    try {
      const s = this.hub.ai.sessions.get(r.session_id);
      if (!s) return;
      let changed = false;
      for (const m of s.messages) {
        const cards = m.torrent_proposals;
        if (!cards?.some((x) => x.id === r.id)) continue;
        m.torrent_proposals = cards.map((x) => (x.id === r.id ? { id: r.id, state } : x));
        changed = true;
      }
      if (changed) this.hub.ai.sessions.save(s.session_id, s.task_type, s.messages);
    } catch (e) { console.error(`[torrents] the chat was not updated ${errCode(e)}`); }
  }

  /** How each card ended so far, for the chat that shows them (a Start tapped while the reply still streamed included). */
  chatCards(ids: string[]): { id: string; state?: "started" | "cancelled" }[] {
    return ids.map((id) => {
      const r = this.row(id);
      return r && (r.state === "started" || r.state === "cancelled") ? { id, state: r.state } : { id };
    });
  }

  /** Start (`POST /torrents/proposals/:id/start`): the owner's tap adds exactly the torrent the card showed. */
  async start(id: string, now = new Date()): Promise<TorrentProposalView> {
    const r = this.needed(id);
    if (this.starting.has(id)) throw new StoreError(409, STARTING);
    if (r.state === "started") throw new StoreError(409, "It was started already.");
    if (r.state === "cancelled") throw new StoreError(409, "It was cancelled.");
    if (r.expires_at <= now.toISOString()) throw new StoreError(409, "This torrent card expired after 24 hours. Ask again to see it once more.");
    const server = this.server();
    if (!server) throw new StoreError(409, "No torrent server is set up any more. Name one in Settings, Torrent server, next to Machines.");
    if (server.machine !== r.machine) throw new StoreError(409, `The torrent server is now ${server.machine}, not ${r.machine} as this card says. Ask again to see it for ${server.machine}.`);
    // Checked and claimed with no await between: one Start reaches Transmission, and Cancel waits for it.
    this.starting.add(id);
    try {
      try {
        const a = await this.rpc("torrent-add", r.metainfo ? { metainfo: r.metainfo } : { filename: r.link }, 90);
        const added = (a["torrent-added"] ?? a["torrent-duplicate"]) as { hashString?: string } | undefined;
        if (added?.hashString && added.hashString.toLowerCase() !== r.info_hash) throw new StoreError(502, "Transmission added a different torrent than the card showed.");
      } catch (e) {
        // The answer can be lost after Transmission took it (a dropped connection, a timeout): ask before saying Not started.
        let there = false;
        try { there = (await this.torrents([r.info_hash])).some((t) => (t.hashString ?? "").toLowerCase() === r.info_hash); } catch { /* still unreachable */ }
        if (!there) {
          this.setState(r, "failed", (e as Error).message);
          console.log("[torrents] 1 torrent not started");
          return (await this.view(id))!;
        }
      }
      this.setState(r, "started");
    } finally { this.starting.delete(id); }
    console.log(`[torrents] 1 torrent started on the torrent server`);
    return (await this.view(id))!;
  }

  /** Cancel (`POST /torrents/proposals/:id/cancel`): never started. */
  async cancel(id: string): Promise<TorrentProposalView> {
    const r = this.needed(id);
    if (this.starting.has(id)) throw new StoreError(409, STARTING);
    if (r.state === "started") throw new StoreError(409, "It was started already.");
    if (r.state !== "cancelled") this.setState(r, "cancelled");
    return (await this.view(id))!;
  }
}

const STARTING = "Start was tapped and is still on its way to Transmission. Look again in a moment.";

/** A state in the words torrent_status uses. */
const STATE_WORDS: Record<TorrentProgress["state"], string> = {
  downloading: "downloading", metadata: "getting the file list", done: "done", paused: "paused", checking: "checking its files",
  queued: "waiting its turn", error: "error", removed: "not in Transmission any more", unreachable: "torrent server not answering",
};
