import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TORRENT_BUTTONS, TORRENT_TEXTS, torrentBytes, torrentDuration, torrentFace, torrentProgressLine, torrentSizeLine, type TorrentProgress, type TorrentProposalView } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cases EACore's TorrentsTests reads too. */
interface Cases {
  bytes: { n: number; words: string }[];
  durations: { seconds: number; words: string }[];
  sizes: { size: number | null; files: number | null; line: string }[];
  progress: { name: string; progress: TorrentProgress; line: string }[];
  faces: { name: string; view: Partial<TorrentProposalView> | null; stored?: "started" | "cancelled"; line: string; error?: string; showFacts: boolean; buttons: string[]; bar?: { percent: number; done: boolean }; moving: boolean }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(here, "torrent-cases.json"), "utf8")) as Cases;

const card = (v: Partial<TorrentProposalView>): TorrentProposalView => ({ id: "c1", name: "debian.iso", size: 1, files: 1, source: "the link you gave", info_hash: "a".repeat(40), machine: "storage", state: "proposed", expires_at: "2026-12-06T12:00:00Z", ...v });

test("torrents: sizes, times and progress in the words every device uses", () => {
  for (const c of cases.bytes) assert.equal(torrentBytes(c.n), c.words, String(c.n));
  for (const c of cases.durations) assert.equal(torrentDuration(c.seconds), c.words, String(c.seconds));
  for (const c of cases.sizes) assert.equal(torrentSizeLine(c), c.line, JSON.stringify(c));
  for (const c of cases.progress) assert.equal(torrentProgressLine(c.progress), c.line, c.name);
});

test("torrents: a card's face for each state, the same on every device", () => {
  for (const c of cases.faces) {
    const f = torrentFace(c.view ? card(c.view) : null, c.stored);
    assert.equal(f.line, c.line, c.name);
    assert.equal(f.error, c.error, c.name);
    assert.equal(f.showFacts, c.showFacts, c.name);
    assert.deepEqual(f.buttons, c.buttons, c.name);
    assert.deepEqual(f.progress, c.bar, c.name);
    assert.equal(f.moving, c.moving, c.name);
  }
  // Every button has words, and the card never says it started before it did.
  for (const b of ["start", "cancel", "retry"] as const) assert.ok(TORRENT_BUTTONS[b]);
  assert.match(TORRENT_TEXTS.notStarted, /until you tap Start/);
  assert.match(TORRENT_TEXTS.replyNote, /until you tap Start/);
});
