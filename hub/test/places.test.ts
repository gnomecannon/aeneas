import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHub } from "./helpers.js";
import { setBackendOverride } from "../src/ai/backends.js";
import { cloudScrubber } from "../src/ai/backends.js";
import { cloudSecrets } from "../src/ai/tools.js";
import { scripted } from "./ai-helpers.js";
import { filingPrompt, queueFiling } from "../src/capture-filer.js";

interface CaptureResponse { capture: any; suggested_kind: string }

const diaryBody = (t: ReturnType<typeof makeHub>, cap: any) => String(t.hub.store.get(String(t.hub.store.get(cap.id)!.fields.diary_id))!.fields.body);

test("places: a capture keeps the place picked and its spot, and its diary line says where it was", async () => {
  const t = makeHub();
  const b = scripted([() => ({ text: "Diary only" }), () => ({ text: "Diary only" }), () => ({ text: "Diary only" }), () => ({ text: "Diary only" }), () => ({ text: "Diary only" })]);
  setBackendOverride(b);
  try {
    const gym = t.hub.store.create("place", { name: "Gym", address: "1 Example Rd" });
    const post = async (json: Record<string, unknown>) => {
      const res = await t.api("/capture", { method: "POST", json: { source: "iphone", auto: true, ...json } });
      assert.equal(res.status, 201);
      return ((await res.json()) as CaptureResponse).capture;
    };

    const a = await post({ text: "Leg day done", place_id: gym.id });
    assert.equal(t.hub.store.get(a.id)!.fields.place, "Gym");
    assert.match(diaryBody(t, a), /- \d\d:\d\d Leg day done \(at Gym\)\n/);

    // The spot is kept to about a meter; with no place picked and none near, only the spot is said.
    const b2 = await post({ text: "Parked by the stairs", location: { lat: 45.523123456, lon: -122.676549999, accuracy_m: 7.6, at: "2026-12-07T12:00:00Z" } });
    const parked = t.hub.store.get(b2.id)!;
    assert.deepEqual(parked.fields.location, { lat: 45.52312, lon: -122.67655, accuracy_m: 8, at: "2026-12-07T12:00:00Z" });
    assert.equal(parked.fields.place, undefined);
    assert.match(diaryBody(t, b2), /Parked by the stairs \(at 45\.52312, -122\.67655\)\n/);

    // Both, and an approximate area.
    const c = await post({ text: "Spin class", place_id: gym.id, location: { lat: 45.5231, lon: -122.6765, accuracy_m: 5 } });
    assert.match(diaryBody(t, c), /Spin class \(at Gym, 45\.52310, -122\.67650\)\n/);
    const d = await post({ text: "Somewhere in town", location: { lat: 45.5231, lon: -122.6765, accuracy_m: 3000, approximate: true } });
    assert.match(diaryBody(t, d), /Somewhere in town \(near 45\.52, -122\.68\)\n/);

    // A spot out of range is refused like any bad body.
    assert.equal((await t.api("/capture", { method: "POST", json: { text: "x", source: "iphone", location: { lat: 95, lon: 0 } } })).status, 422);
    // A place that is not a live one is left out.
    t.hub.store.patch(gym.id, { deleted_at: new Date().toISOString() });
    const e = await post({ text: "After the gym closed", place_id: gym.id });
    assert.equal(t.hub.store.get(e.id)!.fields.place_id, undefined);
    assert.equal(t.hub.store.get(e.id)!.fields.place, undefined);
    assert.match(diaryBody(t, e), /After the gym closed\n/);
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("places: with none picked, a saved spot nearby or \"at <place>\" in the words names the place", async () => {
  const t = makeHub();
  setBackendOverride(scripted([() => ({ text: "Diary only" }), () => ({ text: "Diary only" }), () => ({ text: "Diary only" })]));
  try {
    const trail = t.hub.store.create("place", { name: "Trailhead", lat: 45.5231, lon: -122.6765 });
    t.hub.store.create("place", { name: "Home", home: true });
    const post = async (json: Record<string, unknown>) => ((await (await t.api("/capture", { method: "POST", json: { source: "iphone", auto: true, ...json } })).json()) as CaptureResponse).capture;
    // About 50 m from the saved spot.
    const a = await post({ text: "Muddy today", location: { lat: 45.52355, lon: -122.6765, accuracy_m: 12 } });
    assert.equal(t.hub.store.get(a.id)!.fields.place_id, trail.id);
    assert.match(diaryBody(t, a), /Muddy today \(at Trailhead, 45\.52355, -122\.67650\)\n/);
    const b = await post({ text: "Finally at home" });
    assert.equal(t.hub.store.get(b.id)!.fields.place, "Home");
    // "Going to" is not "at".
    const c = await post({ text: "Going home soon" });
    assert.equal(t.hub.store.get(c.id)!.fields.place, undefined);
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("places: a work capture and any capture while Places is off keep neither a place nor a spot", async () => {
  const t = makeHub();
  setBackendOverride(scripted([() => ({ text: "Diary only" }), () => ({ text: "Diary only" })]));
  try {
    const gym = t.hub.store.create("place", { name: "Gym" });
    const spot = { lat: 45.5231, lon: -122.6765, accuracy_m: 5 };
    const w = ((await (await t.api("/capture", { method: "POST", json: { text: "work: send the deck", source: "iphone", auto: true, place_id: gym.id, location: spot } })).json()) as CaptureResponse).capture;
    const kept = t.hub.store.get(w.id)!;
    assert.equal(kept.fields.place_id, undefined);
    assert.equal(kept.fields.location, undefined);
    // One saved on a device while the hub was away, then pushed: sorted, and still nothing kept.
    const id = "8d7c6b5a-4e3f-4a2b-9c1d-0e1f2a3b4c5d";
    t.hub.store.create("capture", { text: "work: call the client", source: "iphone", processed: false, sort: true, place_id: gym.id, location: spot }, "personal", id);
    const { sortCapture } = await import("../src/capture-filer.js");
    sortCapture(t.hub, t.hub.store.get(id)!);
    assert.equal(t.hub.store.get(id)!.fields.location, undefined);
    assert.equal(t.hub.store.get(id)!.fields.place_id, undefined);

    assert.equal((await t.api("/modules", { method: "PUT", json: { places: false } })).status, 200);
    const off = ((await (await t.api("/capture", { method: "POST", json: { text: "Leg day", source: "iphone", auto: true, place_id: gym.id, location: spot } })).json()) as CaptureResponse).capture;
    const offKept = t.hub.store.get(off.id)!;
    assert.equal(offKept.fields.location, undefined);
    assert.equal(offKept.fields.place, undefined);
    assert.match(diaryBody(t, off), /Leg day\n/);
    // "at the gym" names nothing either while it is off.
    const words = ((await (await t.api("/capture", { method: "POST", json: { text: "Leg day at the gym", source: "iphone", auto: true } })).json()) as CaptureResponse).capture;
    assert.equal(t.hub.store.get(words.id)!.fields.place, undefined);
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("places: the filer is told where it was written, with the place's address", async () => {
  const t = makeHub();
  const b = scripted([() => ({ text: "Diary only" })]);
  setBackendOverride(b);
  try {
    const gym = t.hub.store.create("place", { name: "Gym", address: "1 Example Rd" });
    await t.api("/capture", { method: "POST", json: { text: "Class at 6 tomorrow", source: "iphone", auto: true, place_id: gym.id, location: { lat: 45.5231, lon: -122.6765, accuracy_m: 5 } } });
    await queueFiling(t.hub, "none");
    const prompt = b.seen[0].at(-1)!.content;
    assert.match(prompt, /wrote it at their saved place "Gym" \(address: 1 Example Rd\), at the exact spot 45\.52310, -122\.67650\. That is only where they were/);
    assert.doesNotMatch(filingPrompt("x", new Date()), /saved place/);
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("places: a place's name is one short line, its spot both or neither, and one place is home", () => {
  const t = makeHub();
  try {
    const a = t.hub.store.create("place", { name: "  Home \n base ", home: true });
    assert.equal(t.hub.store.get(a.id)!.fields.name, "Home base");
    const b = t.hub.store.create("place", { name: "x".repeat(80), lat: 45 });
    assert.equal(String(t.hub.store.get(b.id)!.fields.name).length, 60);
    assert.equal(t.hub.store.get(b.id)!.fields.lat, undefined);
    t.hub.store.patch(b.id, { home: true });
    assert.equal(t.hub.store.get(a.id)!.fields.home, false, "setting home on one place takes it off the other");
    assert.equal(t.hub.store.get(b.id)!.fields.home, true);
  } finally { t.cleanup(); }
});

test("places: nothing bound for a cloud model holds a spot or a saved address", () => {
  const t = makeHub();
  try {
    t.hub.store.create("place", { name: "Home", address: "12 Example St, Springfield" });
    const scrub = cloudScrubber(cloudSecrets(t.hub.store));
    assert.equal(scrub("- 08:10 Parked by the stairs (at Home, 45.52312, -122.67655)"), "- 08:10 Parked by the stairs (at Home, [withheld])");
    assert.equal(scrub("Home is at 12 Example St, Springfield."), "Home is at [withheld].");
    assert.equal(scrub('{"location":{"lat":45.5,"lon":-122.6,"accuracy_m":8}}'), '{"location":{"lat": "[withheld]","lon": "[withheld]","accuracy_m":8}}');
    // An approximate area is a town, and plain numbers are left.
    assert.equal(scrub("near 45.52, -122.68"), "near 45.52, -122.68");
    assert.equal(scrub("1.0.31 and 2.5 and 3.14159"), "1.0.31 and 2.5 and 3.14159");
    // With nothing to withhold by name, spots still go.
    assert.equal(cloudScrubber([])("(at 45.52312, -122.67655)"), "(at [withheld])");
  } finally { t.cleanup(); }
});

test("places: the assistant may save a place with a name and an address, never a position", async () => {
  const t = makeHub();
  const b = scripted([() => ({ calls: [{ name: "create_item", arguments: { kind: "place", fields: { name: "Gym", address: "1 Example Rd", lat: 1, lon: 2 } } }] }), () => ({ text: "Saved Gym." })]);
  setBackendOverride(b);
  try {
    await t.hub.ai.chat({ session_id: "s1", message: "save the gym at 1 Example Rd as a place" } as any);
    const p = t.hub.store.list({ kind: "place" })[0];
    assert.equal(p.fields.name, "Gym");
    assert.equal(p.fields.address, "1 Example Rd");
    assert.equal(p.fields.lat, undefined);
  } finally { setBackendOverride(null); t.cleanup(); }
});
