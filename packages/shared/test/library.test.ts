import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LIBRARY_AREA_IDS, isDefaultLibraryOrder, libraryMoved, libraryNeighbor, libraryOrder, readLibraryOrder } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cases EACore's LibraryOrderTests reads too, so every device puts the areas in the same order. */
interface Cases {
  areas: string[];
  read: { raw: unknown; ok: string[] | null }[];
  order: { why: string; saved: string[] | null; order: string[] }[];
  moved: { why: string; saved: string[]; id: string; target: string; result: string[] }[];
  neighbor: { shown: string[]; id: string; delta: -1 | 1; result: string | null }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(here, "library-order-cases.json"), "utf8")) as Cases;

test("library order: the areas and their default order", () => {
  assert.deepEqual([...LIBRARY_AREA_IDS], cases.areas);
});

test("library order: what the setting takes", () => {
  for (const c of cases.read) assert.deepEqual(readLibraryOrder(c.raw), c.ok, JSON.stringify(c.raw).slice(0, 80));
});

test("library order: saved areas first, the rest at the end in their default order, unknown ids skipped", () => {
  for (const c of cases.order) assert.deepEqual(libraryOrder(c.saved), c.order, c.why);
  assert.equal(isDefaultLibraryOrder(null), true);
  assert.equal(isDefaultLibraryOrder(["plan", "notes"]), true, "naming the first areas in their places is the default");
  assert.equal(isDefaultLibraryOrder(["garden"]), true);
  assert.equal(isDefaultLibraryOrder(["notes"]), false);
});

test("library order: a drag moves one area to another's place", () => {
  for (const c of cases.moved) {
    const out = libraryMoved(c.saved, c.id, c.target);
    assert.deepEqual(out, c.result, c.why);
    assert.notEqual(readLibraryOrder(out), null, "the result is always a setting the hub takes");
  }
});

test("library order: a drag in a setting full of a newer app's areas still fits", () => {
  const saved = Array.from({ length: 40 }, (_, i) => `newer${i}`);
  const out = libraryMoved(saved, "tech", "plan");
  assert.equal(out.length, 40);
  assert.deepEqual(libraryOrder(out), libraryOrder(["tech", "plan"]));
  assert.notEqual(readLibraryOrder(out), null);
});

test("library order: Move up and Move down pass the area shown next to it", () => {
  for (const c of cases.neighbor) assert.equal(libraryNeighbor(c.shown, c.id, c.delta), c.result, JSON.stringify(c));
});
