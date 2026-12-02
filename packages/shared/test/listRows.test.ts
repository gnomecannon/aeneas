import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AVATAR_COLORS, avatarColorIndex, categoryLabel, factTitle, personInitials, personSubtitle } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cases EACore's ListRowsTests reads too, so a fact's title and a person's row read the same on every device. */
interface Cases {
  factTitles: { key: string; person?: string; title: string }[];
  initials: { name: string; initials: string }[];
  palette: string[];
  colors: { name: string; index: number }[];
  today: string;
  subtitles: { name: string; fields: Record<string, unknown>; subtitle: string | null }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(here, "list-rows-cases.json"), "utf8")) as Cases;

test("list rows: a fact's title from its key", () => {
  for (const c of cases.factTitles) assert.equal(factTitle(c.key, c.person), c.title, JSON.stringify(c));
});

test("list rows: a person's initials", () => {
  for (const c of cases.initials) assert.equal(personInitials(c.name), c.initials, c.name);
});

test("list rows: a person's color, the same for the same name whatever its case and spaces", () => {
  assert.deepEqual(AVATAR_COLORS, cases.palette);
  for (const c of cases.colors) assert.equal(avatarColorIndex(c.name), c.index, c.name);
  // Names spread over the colors rather than all landing on one.
  const used = new Set(["Jamie", "Alex", "Robin", "Casey", "Devon", "Kim", "Sam", "Avery", "Jordan", "Riley", "Morgan", "Quinn"].map((n) => avatarColorIndex(n)));
  assert.ok(used.size >= 5, `only ${used.size} colors used`);
});

test("list rows: the line under a person's name", () => {
  const [y, m, d] = cases.today.split("-").map(Number);
  const now = new Date(y, m - 1, d, 15, 0);
  for (const c of cases.subtitles) assert.equal(personSubtitle({ fields: c.fields }, now) ?? null, c.subtitle, c.name);
});

test("a fact category reads as words, as EACore's FactCategory.label does", () => {
  assert.equal(categoryLabel("gift_idea"), "Gift idea");
  assert.equal(categoryLabel("like"), "Like");
  assert.equal(categoryLabel("health"), "Health");
});
