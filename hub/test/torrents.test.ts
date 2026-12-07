import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { makeHub, type TestHub } from "./helpers.js";
import { scripted } from "./ai-helpers.js";
import { setBackendOverride } from "../src/ai/backends.js";
import { refuseToolCall } from "../src/ai/api-guard.js";
import { availableTools, filingCheck, toolOn, TOOLS } from "../src/ai/tools.js";
import { torrentReady } from "../src/torrent-ready.js";
import { bdecode, readMagnet, readTorrentFile, torrentLinksIn, TRANSMISSION_SH } from "../src/torrents.js";
import { TORRENT_TEXTS, type TorrentProposalView } from "@everythingapp/shared";
import type { ChatOutput } from "../src/ai/index.js";

// Torrents: the assistant shows a torrent as a card; only the owner's Start adds it to their Transmission. The hub
// talks to Transmission with the real script (TRANSMISSION_SH) run by sh on this machine, against a stand-in
// Transmission that checks the sign-in and the session id as Transmission does. Made-up names; nothing leaves this machine.

// ---------- a stand-in Transmission ----------

type Bencodable = number | string | Buffer | Bencodable[] | { [k: string]: Bencodable };
function benc(v: Bencodable): Buffer {
  if (typeof v === "number") return Buffer.from(`i${v}e`);
  if (typeof v === "string" || Buffer.isBuffer(v)) { const b = Buffer.isBuffer(v) ? v : Buffer.from(v); return Buffer.concat([Buffer.from(`${b.length}:`), b]); }
  if (Array.isArray(v)) return Buffer.concat([Buffer.from("l"), ...v.map(benc), Buffer.from("e")]);
  const keys = Object.keys(v).sort();
  return Buffer.concat([Buffer.from("d"), ...keys.flatMap((k) => [benc(k), benc(v[k])]), Buffer.from("e")]);
}
/** A .torrent file: one file of `size` bytes, or several. */
function torrentFile(name: string, files: number[] = [4_000_000_000]): { bytes: Buffer; hash: string } {
  const info: Record<string, Bencodable> = { name, "piece length": 262144, pieces: Buffer.alloc(40, 7) };
  if (files.length === 1) info.length = files[0];
  else info.files = files.map((l, i) => ({ length: l, path: [`part-${i + 1}.bin`] }));
  const bytes = benc({ announce: "https://tracker.example.org/announce", info });
  return { bytes, hash: crypto.createHash("sha1").update(benc(info)).digest("hex") };
}

interface Fake {
  url: string; socket: string; requests: { method: string; arguments: Record<string, unknown> }[]; torrents: Record<string, unknown>[]; password: string; close: () => Promise<void>;
  /** torrent-add answers only once this settles (the torrent is added at once). */
  hold?: Promise<void>;
  /** torrent-add adds the torrent, then the answer is lost (an HTTP 500 stands in for a dropped reply). */
  lostReply?: boolean;
}

async function transmission(opts: { socket?: boolean } = {}): Promise<Fake> {
  const sid = "sid-" + crypto.randomBytes(4).toString("hex");
  const fake: Fake = { url: "", socket: "", requests: [], torrents: [], password: "good-" + crypto.randomBytes(3).toString("hex"), close: async () => {} };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.url !== "/transmission/rpc" || req.method !== "POST") { res.writeHead(404); res.end(); return; }
      const want = `Basic ${Buffer.from(`torrent:${fake.password}`).toString("base64")}`;
      if (req.headers.authorization !== want) { res.writeHead(401); res.end("Unauthorized"); return; }
      if (req.headers["x-transmission-session-id"] !== sid) { res.writeHead(409, { "X-Transmission-Session-Id": sid }); res.end(); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { method: string; arguments?: Record<string, unknown> };
      fake.requests.push({ method: body.method, arguments: body.arguments ?? {} });
      const ok = (a: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ result: "success", arguments: a })); };
      if (body.method === "session-get") return ok({ version: "4.0.6 (38c164933e)" });
      if (body.method === "torrent-get") {
        const ids = body.arguments?.ids as string[] | undefined;
        return ok({ torrents: fake.torrents.filter((t) => !ids || ids.includes(String(t.hashString))) });
      }
      if (body.method === "torrent-add") {
        const a = body.arguments ?? {};
        const facts = a.metainfo ? readTorrentFile(Buffer.from(String(a.metainfo), "base64")) : readMagnet(String(a.filename));
        const t = { id: fake.torrents.length + 1, name: facts.name, hashString: facts.info_hash, status: 4, percentDone: 0.25, sizeWhenDone: facts.size ?? 0, rateDownload: 5_200_000, eta: 720, error: 0, errorString: "", peersConnected: 9, metadataPercentComplete: 1, addedDate: 1_800_000_000 + fake.torrents.length };
        fake.torrents.push(t);
        const answer = () => { if (fake.lostReply) { res.writeHead(500); res.end(); } else ok({ "torrent-added": { id: t.id, name: t.name, hashString: t.hashString } }); };
        if (fake.hold) { void fake.hold.then(answer); return; }
        return answer();
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: "method name not recognized" }));
    });
  });
  if (opts.socket) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-tr-"));
    fake.socket = path.join(dir, "web.sock");
    await new Promise<void>((r) => server.listen(fake.socket, r));
    fake.close = async () => { await new Promise<void>((r) => server.close(() => r())); fs.rmSync(dir, { recursive: true, force: true }); };
  } else {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/transmission/rpc`;
    fake.close = () => new Promise<void>((r) => server.close(() => r()));
  }
  return fake;
}

/** The hub's own machine as the torrent server, its password in a file there. */
function setUp(t: TestHub, fake: Fake): { machine: string; pwfile: string } {
  const machine = t.hub.torrents.machines().find((m) => t.hub.ai.hosts.hosts().find((h) => h.name === m)?.local)!;
  const pwfile = path.join(t.dir, "web-password");
  fs.writeFileSync(pwfile, `${fake.password}\n`, { mode: 0o600 });
  t.hub.torrents.setServer({ machine, address: fake.socket || fake.url, user: "torrent", password_file: pwfile });
  return { machine, pwfile };
}

const MAGNET_HASH = "c9e15763f722f23e98a29decdfae341b98d53056";
const MAGNET = `magnet:?xt=urn:btih:${MAGNET_HASH}&dn=debian-13.2.0-amd64-netinst.iso&xl=754974720&tr=https%3A%2F%2Ftracker.example.org%2Fannounce`;

const view = async (t: TestHub, id: string) => (await (await t.api(`/torrents/proposals/${id}`)).json()) as TorrentProposalView;
const post = (t: TestHub, id: string, what: string) => t.api(`/torrents/proposals/${id}/${what}`, { method: "POST", json: {} });

/** The owner asks in a chat; the scripted model calls start_torrent with `link`, then answers `answer`. */
async function ask(t: TestHub, message: string, link: string, answer = "Here it is."): Promise<{ out: ChatOutput; model: ReturnType<typeof scripted> }> {
  const model = scripted([() => ({ calls: [{ name: "start_torrent", arguments: { link } }] }), () => ({ text: answer })]);
  setBackendOverride(model);
  const out = (await (await t.api("/ai/chat", { method: "POST", json: { session_id: "torrent-chat", message } })).json()) as ChatOutput & { torrent_proposals?: { id: string }[] };
  return { out, model };
}

async function finish(t: TestHub, fakes: Fake[]) {
  setBackendOverride(null);
  t.cleanup();
  for (const f of fakes) await f.close();
}

// ---------- reading torrents and links ----------

test("torrents: a .torrent file gives its name, v1 info hash, size and file count; malformed and v2-only files are refused", () => {
  const one = torrentFile("debian-13.2.0-amd64-DVD-1.iso");
  assert.deepEqual(readTorrentFile(one.bytes), { name: "debian-13.2.0-amd64-DVD-1.iso", info_hash: one.hash, size: 4_000_000_000, files: 1 });
  const many = torrentFile("Blender Demo Files", [1000, 2000, 3000]);
  assert.deepEqual(readTorrentFile(many.bytes), { name: "Blender Demo Files", info_hash: many.hash, size: 6000, files: 3 });
  // A name with direction and zero-width characters shows without them.
  assert.equal(readTorrentFile(torrentFile("ubuntu‮​-24.04.iso").bytes).name, "ubuntu -24.04.iso");
  assert.throws(() => readTorrentFile(Buffer.from("<html>not found</html>")), /did not give a torrent file/);
  assert.throws(() => readTorrentFile(benc({ info: { name: "x", "meta version": 2, "file tree": {} } })), /BitTorrent v2/);
  assert.throws(() => bdecode(Buffer.from("l".repeat(100) + "e".repeat(100))), /nested too deep/);
  assert.throws(() => bdecode(Buffer.from("99999:abc")), /runs past the end/);
});

test("torrents: a magnet link gives its hash (hex or base32), name and size; one with no v1 hash is refused", () => {
  assert.deepEqual(readMagnet(MAGNET), { name: "debian-13.2.0-amd64-netinst.iso", info_hash: MAGNET_HASH, size: 754974720, files: null });
  const b32 = Buffer.from(MAGNET_HASH, "hex");
  let bits = 0, value = 0, s = "";
  for (const byte of b32) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { s += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  assert.equal(readMagnet(`magnet:?xt=urn:btih:${s}`).info_hash, MAGNET_HASH);
  assert.equal(readMagnet(`magnet:?xt=urn:btih:${MAGNET_HASH}`).name, `Torrent ${MAGNET_HASH.slice(0, 8)}`);
  assert.throws(() => readMagnet("magnet:?xt=urn:btmh:1220abcdef"), /BitTorrent v2 only/);
  assert.throws(() => readMagnet("magnet:?dn=nothing"), /no torrent hash/);
  assert.throws(() => readMagnet("https://example.org/x.torrent"), /not a magnet link/);
});

test("torrents: torrent_links finds .torrent files and magnet links on a page, resolved and once each, with their text", () => {
  const html = `<html><body>
    <a href="debian-13.2.0-amd64-netinst.iso.torrent">netinst <b>torrent</b></a>
    <a class=x href='/debian-cd/13.2.0/amd64/bt-dvd/debian-13.2.0-amd64-DVD-1.iso.torrent?x=1'>DVD 1</a>
    <a href="${MAGNET.replace(/&/g, "&amp;")}">Magnet</a>
    <a href="debian-13.2.0-amd64-netinst.iso.torrent">again</a>
    <a href="SHA256SUMS">checksums</a><a href="javascript:alert(1)">no</a><abbr>not a link</abbr>
    <a href="https://cdimage.example.org/other.torrent"></a>
  </body></html>`;
  const links = torrentLinksIn(html, "https://cdimage.example.org/debian-cd/current/amd64/bt-cd/");
  assert.deepEqual(links, [
    { text: "netinst torrent", link: "https://cdimage.example.org/debian-cd/current/amd64/bt-cd/debian-13.2.0-amd64-netinst.iso.torrent" },
    { text: "DVD 1", link: "https://cdimage.example.org/debian-cd/13.2.0/amd64/bt-dvd/debian-13.2.0-amd64-DVD-1.iso.torrent?x=1" },
    { text: "Magnet", link: MAGNET },
    { text: "other.torrent", link: "https://cdimage.example.org/other.torrent" },
  ]);
});

// ---------- the torrent server ----------

test("torrents: the server is set in Settings, checked, and only the owner reaches its routes", async () => {
  const t = makeHub();
  const fake = await transmission();
  try {
    assert.equal(torrentReady(t.hub.cfg), false);
    const r0 = (await (await t.api("/torrents/server")).json()) as { server: unknown; machines: string[]; default_address: string };
    assert.equal(r0.server, null);
    assert.ok(r0.machines.length >= 1);
    assert.equal(r0.default_address, "http://127.0.0.1:9091/transmission/rpc");
    const put = (json: unknown) => t.api("/torrents/server", { method: "PUT", json });
    assert.match(((await (await put({ machine: "nowhere" })).json()) as { error: string }).error, /not one of your machines/);
    assert.match(((await (await put({ machine: r0.machines[0], address: "ftp://x" })).json()) as { error: string }).error, /http/);
    assert.match(((await (await put({ machine: r0.machines[0], password_file: "/a", password_item: "b" })).json()) as { error: string }).error, /one way/);
    assert.match(((await (await put({ machine: r0.machines[0], password_file: "relative/path" })).json()) as { error: string }).error, /full path/);
    const { machine } = setUp(t, fake);
    assert.equal(torrentReady(t.hub.cfg), true);
    assert.equal(((await (await t.api("/torrents/server")).json()) as { server: { machine: string } }).server.machine, machine);
    // The settings file is the owner's alone.
    assert.equal(fs.statSync(path.join(t.dir, "torrent-server.json")).mode & 0o777, 0o600);
    // Check: the script asks for the session id, signs in with the password from the file, and gets the version.
    const check = (await (await t.api("/torrents/server/check", { method: "POST", json: {} })).json()) as { version: string };
    assert.equal(check.version, "4.0.6 (38c164933e)");
    // The assistant's tools never reach these routes, and a call marked as theirs is refused by the routes too.
    for (const p of ["/torrents/server", "/torrents/proposals/abc", "/torrents/proposals/abc/start"]) assert.ok(refuseToolCall("GET", p) && refuseToolCall("POST", p), p);
    const asAssistant = await t.api("/torrents/server", { headers: { "x-ea-origin": "assistant" } });
    assert.equal(asAssistant.status, 403);
    // Machines off: the routes answer 404 and the tools are not offered.
    t.hub.modules.set({ homelab: false });
    assert.equal((await t.api("/torrents/server")).status, 404);
    assert.equal(torrentReady(t.hub.cfg), false);
    t.hub.modules.set({ homelab: true });
    // Taken away: no server, no tools.
    assert.equal(((await (await t.api("/torrents/server", { method: "DELETE" })).json()) as { server: unknown }).server, null);
    assert.equal(torrentReady(t.hub.cfg), false);
  } finally { await finish(t, [fake]); }
});

test("torrents: Transmission's refusals and a server that is gone are said in words; nothing is shown", async () => {
  const t = makeHub();
  const fake = await transmission({ socket: true });
  try {
    const { machine, pwfile } = setUp(t, fake);
    assert.equal((await t.hub.torrents.check()).version, "4.0.6 (38c164933e)");
    // A wrong password.
    fs.writeFileSync(pwfile, "wrong\n");
    await assert.rejects(t.hub.torrents.check(), /refused the user name or password/);
    // The password file is gone (the vault was erased).
    fs.rmSync(pwfile);
    await assert.rejects(t.hub.torrents.check(), /password file .* is not there/);
    // The socket is gone too: the server is not there, and start_torrent shows no card.
    fs.writeFileSync(pwfile, fake.password);
    await fake.close();
    await assert.rejects(t.hub.torrents.check(), new RegExp(`torrent server on ${machine} is not there`));
    const { out } = await ask(t, "Download the Debian netinst ISO", MAGNET);
    assert.equal((out as { torrent_proposals?: unknown }).torrent_proposals, undefined);
    // A TCP address nobody answers on.
    t.hub.torrents.setServer({ machine, address: "http://127.0.0.1:9/transmission/rpc", user: "torrent", password_file: pwfile });
    await assert.rejects(t.hub.torrents.check(), /not answering/);
  } finally { await finish(t, []); }
});

test("torrents: the script never puts the password on a command line", () => {
  // The password reaches curl only as a header in its config on its input (-K -), never as an argument.
  assert.ok(!/curl[^\n]*(?:-u|--user)\b/.test(TRANSMISSION_SH));
  assert.match(TRANSMISSION_SH, /conf \| curl -s --max-time 15 -K -/);
  assert.match(TRANSMISSION_SH, /conf \| curl -s --max-time "\$limit" -K -/);
});

// ---------- cards ----------

test("torrents: start_torrent shows a card and starts nothing; Start adds exactly that torrent; the chat keeps how it ended", async () => {
  const t = makeHub();
  const fake = await transmission({ socket: true });
  try {
    const { machine } = setUp(t, fake);
    const { out } = await ask(t, `Download the Debian netinst ISO: ${MAGNET}`, MAGNET, "I've started downloading it.");
    const cards = (out as { torrent_proposals?: { id: string }[] }).torrent_proposals!;
    assert.equal(cards.length, 1);
    // Nothing was added: only a check that it is not there yet.
    assert.deepEqual(fake.requests.map((r) => r.method), ["torrent-get"]);
    // A reply that says it started is set right.
    assert.ok(out.reply.endsWith(TORRENT_TEXTS.replyNote), out.reply);
    const v = await view(t, cards[0].id);
    assert.equal(v.state, "proposed");
    assert.equal(v.name, "debian-13.2.0-amd64-netinst.iso");
    assert.equal(v.size, 754974720);
    assert.equal(v.source, "the link you gave");
    assert.equal(v.machine, machine);
    // The chat keeps the card under the reply.
    const chat = (await (await t.api("/ai/sessions/torrent-chat")).json()) as { messages: { role: string; torrent_proposals?: { id: string; state?: string }[] }[] };
    assert.deepEqual(chat.messages.at(-1)!.torrent_proposals, [{ id: cards[0].id }]);
    // Start: the owner's tap adds the magnet link the card showed.
    const started = (await (await post(t, cards[0].id, "start")).json()) as TorrentProposalView;
    assert.equal(started.state, "started");
    assert.deepEqual(fake.requests.find((r) => r.method === "torrent-add")!.arguments, { filename: MAGNET });
    assert.equal(started.progress!.state, "downloading");
    assert.equal(started.progress!.percent, 25);
    assert.equal(started.progress!.eta_s, 720);
    // Started once: Start and Cancel are refused after.
    assert.equal((await post(t, cards[0].id, "start")).status, 409);
    assert.equal((await post(t, cards[0].id, "cancel")).status, 409);
    const after = (await (await t.api("/ai/sessions/torrent-chat")).json()) as typeof chat;
    assert.deepEqual(after.messages.at(-1)!.torrent_proposals, [{ id: cards[0].id, state: "started" }]);
    // Removed from Transmission: the card says so.
    fake.torrents.length = 0;
    assert.equal((await view(t, cards[0].id)).progress!.state, "removed");
    // The assistant's Start is refused even if it got here.
    assert.equal((await t.api(`/torrents/proposals/${cards[0].id}/start`, { method: "POST", json: {}, headers: { "x-ea-origin": "assistant" } })).status, 403);
  } finally { await finish(t, [fake]); }
});

test("torrents: a .torrent link is fetched and read by the hub, and Start sends that same file", async () => {
  const t = makeHub();
  const fake = await transmission();
  try {
    setUp(t, fake);
    const file = torrentFile("debian-13.2.0-amd64-DVD-1.iso", [3_900_000_000, 100_000_000]);
    const asked: string[] = [];
    t.hub.torrents.fetchFile = async (url) => { asked.push(url); return file.bytes; };
    const link = "https://cdimage.example.org/debian-cd/current/amd64/bt-dvd/debian-13.2.0-amd64-DVD-1.iso.torrent";
    const { out } = await ask(t, "Get me the Debian DVD", link, "It is below. Nothing downloads until you tap Start.");
    // The reply already said it plainly: no note added.
    assert.equal(out.reply, "It is below. Nothing downloads until you tap Start.");
    const id = (out as { torrent_proposals?: { id: string }[] }).torrent_proposals![0].id;
    const v = await view(t, id);
    assert.deepEqual([v.name, v.size, v.files, v.source, v.info_hash], ["debian-13.2.0-amd64-DVD-1.iso", 4_000_000_000, 2, "cdimage.example.org", file.hash]);
    assert.deepEqual(asked, [link]);
    await post(t, id, "start");
    assert.equal(fake.requests.find((r) => r.method === "torrent-add")!.arguments.metainfo, file.bytes.toString("base64"));
    // Only https, and a file that is not a torrent is refused.
    await assert.rejects(t.hub.torrents.propose("http://cdimage.example.org/x.torrent", { sessionId: "s", ownerText: "" }), /only over https/);
    t.hub.torrents.fetchFile = async () => Buffer.from("<html>404</html>");
    await assert.rejects(t.hub.torrents.propose("https://cdimage.example.org/y.torrent", { sessionId: "s", ownerText: "" }), /did not give a torrent file/);
  } finally { await finish(t, [fake]); }
});

test("torrents: a torrent already there gets no card; one found on a page says where; cards expire, cancel, and go with the chat", async () => {
  const t = makeHub();
  const fake = await transmission();
  try {
    setUp(t, fake);
    // Already in Transmission: the tool says so and shows nothing.
    fake.torrents.push({ id: 1, name: "debian-13.2.0-amd64-netinst.iso", hashString: MAGNET_HASH, status: 6, percentDone: 1, sizeWhenDone: 754974720, error: 0 });
    const already = await t.hub.torrents.propose(MAGNET, { sessionId: "s", ownerText: "" });
    assert.deepEqual(already, { already: true, name: "debian-13.2.0-amd64-netinst.iso", state: "done", percent: 100 });
    fake.torrents.length = 0;
    // Found on a page by torrent_links in this chat: the card names the page's site.
    t.hub.torrents.fetchSource = async (url) => ({ body: `<a href="${MAGNET.replace(/&/g, "&amp;")}">netinst</a>`, type: "text/html", finalUrl: url });
    const found = await t.hub.torrents.links("page-chat", "https://www.debian.example.org/distrib/");
    assert.deepEqual(found.links.map((l) => l.link), [MAGNET]);
    const p = await t.hub.torrents.propose(MAGNET, { sessionId: "page-chat", ownerText: "get debian" });
    assert.ok("id" in p);
    assert.equal(p.source, "www.debian.example.org");
    // Neither given by the owner nor found on a page: said as the assistant's.
    const q = await t.hub.torrents.propose(MAGNET, { sessionId: "other-chat", ownerText: "get debian" });
    assert.ok("id" in q && q.source === "a magnet link from the assistant");
    // Cancel: never started.
    assert.equal(((await (await post(t, p.id, "cancel")).json()) as TorrentProposalView).state, "cancelled");
    assert.equal((await post(t, p.id, "start")).status, 409);
    // 24 hours later a card not started is expired and cannot be started.
    const old = await t.hub.torrents.propose(MAGNET, { sessionId: "old-chat", ownerText: "" }, new Date(Date.now() - 25 * 3600_000));
    assert.ok("id" in old);
    assert.equal((await view(t, old.id)).state, "expired");
    assert.match(((await (await post(t, old.id, "start")).json()) as { error: string }).error, /expired/);
    assert.equal(fake.requests.filter((r) => r.method === "torrent-add").length, 0);
    // Deleting a chat deletes its cards.
    const { out } = await ask(t, `Get ${MAGNET}`, MAGNET);
    const card = (out as { torrent_proposals?: { id: string }[] }).torrent_proposals![0].id;
    assert.equal((await t.api(`/torrents/proposals/${card}`)).status, 200);
    assert.equal((await t.api("/ai/sessions/torrent-chat", { method: "DELETE" })).status, 200);
    assert.equal((await t.api(`/torrents/proposals/${card}`)).status, 404);
  } finally { await finish(t, [fake]); }
});

test("torrents: torrent_status says what Transmission has, newest first, in words", async () => {
  const t = makeHub();
  const fake = await transmission();
  try {
    setUp(t, fake);
    fake.torrents.push(
      { id: 1, name: "old.iso", hashString: "a".repeat(40), status: 6, percentDone: 1, sizeWhenDone: 1_500_000_000, addedDate: 100, error: 0 },
      { id: 2, name: "new.iso", hashString: "b".repeat(40), status: 4, percentDone: 0.423, sizeWhenDone: 3_900_000_000, rateDownload: 5_200_000, eta: 4300, addedDate: 200, error: 0, metadataPercentComplete: 1 },
      { id: 3, name: "stuck.iso", hashString: "c".repeat(40), status: 0, percentDone: 0.1, sizeWhenDone: 100, addedDate: 50, error: 3, errorString: "No data found! Ensure your drives are connected" },
    );
    const s = await t.hub.torrents.status();
    assert.deepEqual(s.torrents, [
      { name: "new.iso", state: "downloading", percent: 42.3, size: "3.9 GB", speed: "5.2 MB/s", time_left: "1 hour 12 minutes" },
      { name: "old.iso", state: "done", percent: 100, size: "1.5 GB" },
      { name: "stuck.iso", state: "error", percent: 10, size: "100 bytes", error: "No data found! Ensure your drives are connected" },
    ]);
  } finally { await finish(t, [fake]); }
});

test("torrents: the tools are offered only with a torrent server set, never while a capture is filed, and torrent_links only with web lookups", async () => {
  const t = makeHub();
  const fake = await transmission();
  try {
    const names = () => availableTools(t.hub.cfg, TOOLS, (id) => t.hub.modules.on(id)).map((x) => x.name);
    assert.ok(!names().includes("start_torrent"));
    setUp(t, fake);
    assert.ok(names().includes("start_torrent") && names().includes("torrent_status"));
    // No Tor and not chosen otherwise: no torrent_links (as read_web_page).
    assert.equal(names().includes("torrent_links"), names().includes("read_web_page"));
    const filing = filingCheck((id) => t.hub.modules.on(id));
    for (const n of ["start_torrent", "torrent_status", "torrent_links"]) assert.equal(toolOn(n, filing), false, n);
  } finally { await finish(t, [fake]); }
});

// ---------- races between taps, the reply and Transmission ----------

test("torrents: Cancel while Start is still on its way is refused, and a second Start is too; the card ends started", async () => {
  const t = makeHub();
  const fake = await transmission({ socket: true });
  try {
    setUp(t, fake);
    const { out } = await ask(t, `Get this: ${MAGNET}`, MAGNET);
    const id = (out as { torrent_proposals?: { id: string }[] }).torrent_proposals![0].id;
    let release!: () => void;
    fake.hold = new Promise<void>((r) => { release = r; });
    const starting = post(t, id, "start");
    // Wait until Transmission has the add request: the tap is on its way.
    for (let i = 0; i < 200 && !fake.requests.some((r) => r.method === "torrent-add"); i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(fake.requests.some((r) => r.method === "torrent-add"));
    const cancel = await post(t, id, "cancel");
    assert.equal(cancel.status, 409, "Cancel while starting must not say Cancelled");
    assert.equal((await post(t, id, "start")).status, 409, "a second Start while starting is refused");
    assert.equal((await view(t, id)).state, "proposed");
    release();
    const started = (await (await starting).json()) as TorrentProposalView;
    assert.equal(started.state, "started");
    assert.equal(fake.requests.filter((r) => r.method === "torrent-add").length, 1);
    const chat = (await (await t.api("/ai/sessions/torrent-chat")).json()) as { messages: { torrent_proposals?: { id: string; state?: string }[] }[] };
    assert.deepEqual(chat.messages.at(-1)!.torrent_proposals, [{ id, state: "started" }]);
  } finally { await finish(t, [fake]); }
});

test("torrents: Start whose answer is lost after Transmission took it says started, not Not started", async () => {
  const t = makeHub();
  const fake = await transmission({ socket: true });
  try {
    setUp(t, fake);
    const { out } = await ask(t, `Get this: ${MAGNET}`, MAGNET);
    const id = (out as { torrent_proposals?: { id: string }[] }).torrent_proposals![0].id;
    fake.lostReply = true;
    const v = (await (await post(t, id, "start")).json()) as TorrentProposalView;
    assert.equal(fake.torrents.length, 1);
    assert.equal(v.state, "started");
    assert.equal(v.progress!.state, "downloading");
    // Not taken at all: still Not started, with why.
    fake.torrents.length = 0;
    fake.requests.length = 0;
    const { out: out2 } = await ask(t, `Get this: ${MAGNET}`, MAGNET);
    const id2 = (out2 as { torrent_proposals?: { id: string }[] }).torrent_proposals![0].id;
    fake.lostReply = false;
    fake.password = "changed";
    const v2 = (await (await post(t, id2, "start")).json()) as TorrentProposalView;
    assert.equal(v2.state, "failed");
  } finally { await finish(t, [fake]); }
});

test("torrents: Start tapped while the reply still streams is kept in the chat", async () => {
  const t = makeHub();
  const fake = await transmission({ socket: true });
  try {
    setUp(t, fake);
    const model = scripted([() => ({ text: "" })]);
    let step = 0;
    model.streamTools = async (_msgs, _tools, on) => {
      if (step++ === 0) return { text: "", usage: {}, tool_calls: [{ function: { name: "start_torrent", arguments: { link: MAGNET } } }] };
      const row = t.hub.chatDb.prepare("SELECT id FROM torrent_proposals").get() as { id: string };
      assert.equal(((await (await post(t, row.id, "start")).json()) as TorrentProposalView).state, "started");
      on("Here it is, nothing downloads until you tap Start.");
      return { text: "Here it is, nothing downloads until you tap Start.", usage: {}, tool_calls: [] };
    };
    setBackendOverride(model);
    const out = (await (await t.api("/ai/chat", { method: "POST", json: { session_id: "torrent-chat", message: `Get this: ${MAGNET}` } })).json()) as { torrent_proposals?: { id: string }[] };
    const id = out.torrent_proposals![0].id;
    const chat = (await (await t.api("/ai/sessions/torrent-chat")).json()) as { messages: { torrent_proposals?: { id: string; state?: string }[] }[] };
    assert.deepEqual(chat.messages.at(-1)!.torrent_proposals, [{ id, state: "started" }]);
  } finally { await finish(t, [fake]); }
});
