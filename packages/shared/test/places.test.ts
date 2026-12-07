import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CaptureFields, CaptureRequest, PlaceFields, distanceM, isWorkCapture, osmUrl, placeGuess, placeInText, placeIssue, placeNear, roundSpot, spotAccuracy, spotWords, whereSuffix, type CaptureLocation, type PlaceLike } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cases EACore's PlacesTests reads too. */
interface Cases {
  places: PlaceLike[];
  guess: { name: string; last: { id: string | null; at: string } | null; onHome: boolean; now: string; want: string | null }[];
  suffix: { name: string; place: string | null; location: CaptureLocation | null; want: string }[];
  spot: { location: CaptureLocation; words: string; accuracy: string }[];
}
const cases = JSON.parse(fs.readFileSync(path.join(here, "place-cases.json"), "utf8")) as Cases;

const place = (id: string, name: string, extra: Record<string, unknown> = {}): PlaceLike => ({ id, fields: { name, ...extra } });

test("places: the chip's guess, the same on every device", () => {
  for (const c of cases.guess) assert.equal(placeGuess({ places: cases.places, last: c.last, onHome: c.onHome, now: new Date(c.now) }), c.want, c.name);
});

test("places: what a diary line ends with, and the spot in words", () => {
  for (const c of cases.suffix) assert.equal(whereSuffix(c.place ?? undefined, c.location ?? undefined), c.want, c.name);
  for (const c of cases.spot) {
    assert.equal(spotWords(c.location), c.words, JSON.stringify(c.location));
    assert.equal(spotAccuracy(c.location), c.accuracy, JSON.stringify(c.location));
  }
});

test("places: a place named after \"at\" in the text, whole words, the longest name first", () => {
  const places = [place("a", "Gym"), place("b", "Home"), place("c", "Office"), place("d", "Jamie's house"), place("e", "Jamie's"), place("f", "The Rusty Nail")];
  const at = (t: string) => placeInText(t, places)?.id ?? null;
  assert.equal(at("Great workout at the gym today"), "a");
  assert.equal(at("at home, tired"), "b");
  assert.equal(at("Stuck at my office again"), "c");
  assert.equal(at("Dinner at Jamie's house"), "d");
  assert.equal(at("Dinner at Jamie's"), "e");
  assert.equal(at("Drinks at the Rusty Nail"), "f");
  assert.equal(at("Drinks AT   THE RUSTY   NAIL"), "f");
  assert.equal(at("Going to the gym later"), null);
  assert.equal(at("Look at the gymnastics schedule"), null);
  assert.equal(at("the gym at 5"), null);
  assert.equal(at("chat home screen"), null);
  // A deleted place is never named.
  assert.equal(placeInText("at the gym", [{ ...place("a", "Gym"), deleted_at: "2026-12-01T00:00:00Z" }]), null);
  // A name with characters a pattern would read is taken as written.
  assert.equal(placeInText("at C++ club", [place("x", "C++ club")])?.id, "x");
});

test("places: an exact spot gets the nearest saved place within reach, never an approximate area", () => {
  const home = place("h", "Home", { lat: 45.5231, lon: -122.6765 });
  const gym = place("g", "Gym", { lat: 45.5251, lon: -122.6765 });
  const plain = place("p", "Work");
  const places = [home, gym, plain];
  // About 50 m north of Home.
  assert.equal(placeNear(places, { lat: 45.52355, lon: -122.6765, accuracy_m: 10 })?.id, "h");
  // About 160 m from Home and 60 m from Gym.
  assert.equal(placeNear(places, { lat: 45.52455, lon: -122.6765, accuracy_m: 10 })?.id, "g");
  // About 400 m from both: out of reach even with a wide radius (at most 300 m).
  assert.equal(placeNear(places, { lat: 45.5195, lon: -122.6765, accuracy_m: 2000 }), null);
  // A wider radius reaches further, up to 300 m: about 200 m south of Home.
  assert.equal(placeNear(places, { lat: 45.5213, lon: -122.6765, accuracy_m: 10 }), null);
  assert.equal(placeNear(places, { lat: 45.5213, lon: -122.6765, accuracy_m: 250 })?.id, "h");
  assert.equal(placeNear(places, { lat: 45.5231, lon: -122.6765, approximate: true }), null);
  assert.equal(placeNear(places, undefined), null);
  const d = distanceM({ lat: 45.5231, lon: -122.6765 }, { lat: 45.5251, lon: -122.6765 });
  assert.ok(d > 215 && d < 230, String(d));
});

test("places: spots are kept to about a meter, the schemas take what the contract says", () => {
  assert.deepEqual(roundSpot({ lat: 45.523123456, lon: -122.676549999, accuracy_m: 8.6, at: "2026-12-07T12:00:00Z" }), { lat: 45.52312, lon: -122.67655, accuracy_m: 9, at: "2026-12-07T12:00:00Z" });
  assert.deepEqual(roundSpot({ lat: 1, lon: 2, approximate: true }), { lat: 1, lon: 2, approximate: true });
  assert.ok(CaptureRequest.safeParse({ text: "x", source: "iphone", location: { lat: 45.5, lon: -122.6, accuracy_m: 5 } }).success);
  assert.ok(!CaptureRequest.safeParse({ text: "x", source: "iphone", location: { lat: 91, lon: 0 } }).success);
  assert.ok(!CaptureRequest.safeParse({ text: "x", source: "iphone", location: { lat: 0, lon: 181 } }).success);
  assert.ok(!CaptureRequest.safeParse({ text: "x", source: "iphone", location: { lat: 0, lon: 0, accuracy_m: -1 } }).success);
  assert.ok(!CaptureRequest.safeParse({ text: "x", source: "iphone", location: { lat: "45", lon: 0 } }).success);
  assert.ok(!CaptureRequest.safeParse({ text: "x", source: "iphone", place_id: "not an id" }).success);
  assert.ok(CaptureFields.partial().safeParse({ place: "Gym", place_id: "p", location: { lat: 1, lon: 2 } }).success);
  assert.ok(PlaceFields.safeParse({ name: "Gym", address: "1 Main St", home: true }).success);
  assert.ok(!PlaceFields.safeParse({ name: "Gym", lat: 100 }).success);
});

test("places: the editor's checks, work captures and the map link", () => {
  assert.equal(placeIssue({ name: "Gym" }), null);
  assert.equal(placeIssue({ name: "  " }), "Give the place a name.");
  assert.equal(placeIssue({ name: "x".repeat(61) }), "Keep the name to 60 characters.");
  assert.equal(placeIssue({ name: "a\nb" }), "Keep the name on one line.");
  assert.equal(placeIssue({ name: "Gym", address: "x".repeat(301) }), "Keep the address to 300 characters.");
  assert.ok(isWorkCapture("work: send the deck"));
  assert.ok(isWorkCapture("  Work: send the deck"));
  assert.ok(!isWorkCapture("homework: math"));
  assert.equal(osmUrl({ lat: 45.5231, lon: -122.6765 }), "https://www.openstreetmap.org/?mlat=45.52310&mlon=-122.67650#map=17/45.52310/-122.67650");
});
