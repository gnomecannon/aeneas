import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entity } from "@everythingapp/shared";
import { HubClient } from "./api";
import { engine } from "./engine";
import { addPlace, capture, CAPTURE_HUB_WAIT_MS, completeTask, editPlace } from "./actions";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The hub as it keeps a capture it saved and filed (stamps older than this device's later copy). */
function filed(id: string, text: string): Entity {
  const at = "2026-11-13T10:00:00.000Z";
  const fields = { text, source: "web", processed: true, suggested_kind: "none", sorted_by: "auto", filing: "done", filed: "Tasks: Buy a new bike seat" };
  return { id, kind: "capture", space: "personal", created_at: at, updated_at: at, deleted_at: null, fields, field_ts: Object.fromEntries(Object.keys(fields).map((k) => [k, at])) } as Entity;
}

/** A request that never answers, and fails the way fetch does once its signal is aborted. */
function hungFetch(onSent: (body: { id: string }, signal: AbortSignal) => void = () => undefined) {
  const sent: { body?: { id: string }; signal?: AbortSignal } = {};
  const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    sent.body = JSON.parse(String(init?.body));
    sent.signal = init!.signal!;
    onSent(sent.body!, sent.signal);
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError"))));
  });
  return { sent, fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl };
}

function useHub(fetchImpl: typeof fetch, status: "offline" | "synced") {
  engine.client = new HubClient({ hubUrl: "http://hub.test", token: "t" }, fetchImpl);
  engine.state = { ...engine.state, status };
}

describe("capture", () => {
  beforeEach(async () => {
    await engine.db.entities.clear();
    await engine.db.outbox.clear();
  });
  afterEach(() => {
    engine.client = null;
    engine.state = { ...engine.state, status: "setup" };
  });

  it("with the hub known to be out of reach, saves on this device at once without asking it", async () => {
    const fetchImpl = vi.fn(async () => json(500, {}));
    useHub(fetchImpl as unknown as typeof fetch, "offline");
    const r = await capture("call the vet about Pepper", "web");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r.offline).toBe(true);
    expect((await engine.db.entities.get(r.capture.id))?.fields).toMatchObject({ text: "call the vet about Pepper", processed: false, sort: true });
    const out = await engine.db.outbox.toArray();
    expect(out.map((o) => [o.patch.id, o.patch.create])).toEqual([[r.capture.id, true]]);
  });

  it("a hub that does not answer: saved on this device after the short wait, with the id the hub was sent", async () => {
    // Seconds, not the client's 3 minutes.
    expect(CAPTURE_HUB_WAIT_MS).toBeLessThanOrEqual(10_000);
    const hub = hungFetch();
    useHub(hub.fetchImpl, "synced");
    let done = false;
    const saving = capture("buy a new bike seat", "web", 80).finally(() => (done = true));
    await new Promise((r) => setTimeout(r, 30));
    // Still waiting for the hub inside the limit.
    expect(done).toBe(false);
    expect(hub.sent.signal?.aborted).toBe(false);
    const r = await saving;
    expect(hub.sent.signal?.aborted).toBe(true);
    expect(r.offline).toBe(true);
    expect(r.capture.id).toBe(hub.sent.body?.id);
    expect((await engine.db.entities.get(r.capture.id))?.fields).toMatchObject({ text: "buy a new bike seat", processed: false, sort: true });
    expect((await engine.db.outbox.toArray()).map((o) => o.patch.id)).toEqual([r.capture.id]);
  });

  it("a hub that answers in time: its copy is kept and nothing waits to be sent", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const { id, text } = JSON.parse(String(init?.body)) as { id: string; text: string };
      return json(201, { capture: filed(id, text), suggested_kind: "task" });
    });
    useHub(fetchImpl as unknown as typeof fetch, "synced");
    const r = await capture("buy a new bike seat", "web");
    expect(r.offline).toBe(false);
    expect((await engine.db.entities.get(r.capture.id))?.fields.processed).toBe(true);
    expect(await engine.db.outbox.count()).toBe(0);
  });

  it("sends the place picked and the spot, rounded to about a meter, as place_id and location (Places)", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return json(201, { capture: filed(String(body.id), String(body.text)), suggested_kind: "none" });
    });
    useHub(fetchImpl as unknown as typeof fetch, "synced");
    const place = "0d6f6f1e-1b1a-4c55-9a0e-6b7c8d9e0f12";
    await capture("parked on level 3 by the stairs", "web", undefined, { placeId: place, location: { lat: 45.523104321, lon: -122.676498765, accuracy_m: 7.6, at: "2026-12-07T12:00:00.000Z" } });
    expect(body).toMatchObject({ place_id: place, location: { lat: 45.5231, lon: -122.6765, accuracy_m: 8, at: "2026-12-07T12:00:00.000Z" } });
  });

  it("a work capture sends neither a place nor a spot, to the hub or kept here", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return json(201, { capture: filed(String(body.id), String(body.text)), suggested_kind: "none" });
    });
    useHub(fetchImpl as unknown as typeof fetch, "synced");
    const where = { placeId: "0d6f6f1e-1b1a-4c55-9a0e-6b7c8d9e0f12", location: { lat: 45.5231, lon: -122.6765 } };
    await capture("work: call the vendor back", "web", undefined, where);
    expect(body.place_id).toBeUndefined();
    expect(body.location).toBeUndefined();
    useHub(fetchImpl as unknown as typeof fetch, "offline");
    const r = await capture("work: send the slides", "web", undefined, where);
    const kept = await engine.db.entities.get(r.capture.id);
    expect(kept?.fields.place_id).toBeUndefined();
    expect(kept?.fields.location).toBeUndefined();
  });

  it("kept on this device, the capture holds its place_id and location, for the hub to sort when it arrives", async () => {
    const fetchImpl = vi.fn(async () => json(500, {}));
    useHub(fetchImpl as unknown as typeof fetch, "offline");
    const place = "0d6f6f1e-1b1a-4c55-9a0e-6b7c8d9e0f12";
    const r = await capture("parked on level 3 by the stairs", "web", undefined, { placeId: place, location: { lat: 45.523104, lon: -122.676498, accuracy_m: 12.4 } });
    expect(r.offline).toBe(true);
    expect((await engine.db.entities.get(r.capture.id))?.fields).toMatchObject({ place_id: place, location: { lat: 45.5231, lon: -122.6765, accuracy_m: 12 }, sort: true });
    const [sent] = await engine.db.outbox.toArray();
    expect(sent.patch.fields).toMatchObject({ place_id: place, location: { lat: 45.5231, lon: -122.6765, accuracy_m: 12 } });
  });

  it("the hub's filed copy came in by sync while its answer did not: the copy kept here does not undo the filing", async () => {
    let pulled: Promise<void> = Promise.resolve();
    const hub = hungFetch((body) => (pulled = engine.applyChanges([filed(body.id, "buy a new bike seat")])));
    useHub(hub.fetchImpl, "synced");
    const r = await capture("buy a new bike seat", "web", 40);
    await pulled;
    const here = await engine.db.entities.get(r.capture.id);
    expect(here?.fields).toMatchObject({ processed: true, filing: "done" });
    expect(here?.fields.sort).toBeUndefined();
  });
});

describe("completeTask", () => {
  beforeEach(async () => {
    await engine.db.entities.clear();
    await engine.db.outbox.clear();
  });

  function task(id: string, fields: Record<string, unknown>): Entity {
    const at = "2026-11-10T08:00:00.000Z";
    return { id, kind: "task", space: "personal", created_at: at, updated_at: at, deleted_at: null, fields, field_ts: Object.fromEntries(Object.keys(fields).map((k) => [k, at])) } as Entity;
  }

  it("a repeating task moves on to its next time instead of ending (the Windows widget's Done ended it)", async () => {
    const t = task("6f1c2a52-6a5e-4c1e-9d43-1f1d2b3c4d5e", { title: "Take the pill", status: "next", order: 1, repeat: "every 1 days", remind_at: "2026-11-10T21:00:00.000Z" });
    await engine.db.entities.put(t);
    const after = await completeTask(t);
    expect(after.fields.status).toBe("next");
    expect(Date.parse(String(after.fields.remind_at))).toBeGreaterThan(Date.parse("2026-11-10T21:00:00.000Z"));
    const [sent] = await engine.db.outbox.toArray();
    expect(sent.patch.fields.status).toBeUndefined();
  });

  it("a task that does not repeat is done", async () => {
    const t = task("7a2d3b63-7b6f-4d2f-8e54-2a2e3c4d5e6f", { title: "Buy a new bike seat", status: "next", order: 2 });
    await engine.db.entities.put(t);
    const after = await completeTask(t);
    expect(after.fields).toMatchObject({ status: "done", snoozed_until: null });
    expect(typeof after.fields.done_at).toBe("string");
  });
});

describe("saved places", () => {
  beforeEach(async () => {
    await engine.db.entities.clear();
    await engine.db.outbox.clear();
  });

  function place(id: string, fields: Record<string, unknown>): Entity {
    const at = "2026-12-01T10:00:00.000Z";
    return { id, kind: "place", space: "personal", created_at: at, updated_at: at, deleted_at: null, fields, field_ts: Object.fromEntries(Object.keys(fields).map((k) => [k, at])) } as Entity;
  }

  it("a new place picked at home takes home off the others in the same change", async () => {
    const home = place("5b0c3a1e-0000-4000-8000-000000000001", { name: "Home", home: true });
    await engine.db.entities.put(home);
    const flat = await addPlace({ name: "  New   flat ", address: " 12 Example St ", home: true }, [home]);
    expect(flat.fields).toEqual({ name: "New flat", address: "12 Example St", home: true });
    expect((await engine.db.entities.get(home.id))?.fields.home).toBe(false);
    const gym = await addPlace({ name: "Gym", lat: 45.5231, lon: -122.6765 }, [home, flat]);
    expect(gym.fields).toEqual({ name: "Gym", lat: 45.5231, lon: -122.6765 });
    expect((await engine.db.entities.get(flat.id))?.fields.home).toBe(true);
  });

  it("an edit writes only what changed; an emptied address and a forgotten spot are cleared", async () => {
    const gym = place("5b0c3a1e-0000-4000-8000-000000000002", { name: "Gym", address: "1 Example Rd", lat: 45.5231, lon: -122.6765 });
    const home = place("5b0c3a1e-0000-4000-8000-000000000003", { name: "Home", home: true });
    await engine.db.entities.bulkPut([gym, home]);
    await editPlace(gym, { name: "Gym", address: "", home: false, forgetSpot: true }, [gym, home]);
    const [sent] = await engine.db.outbox.toArray();
    expect(sent.patch.fields).toEqual({ address: null, lat: null, lon: null });
    await engine.db.outbox.clear();
    await editPlace(gym, { name: "Gym", address: "1 Example Rd", home: true }, [gym, home]);
    const out = (await engine.db.outbox.toArray()).map((o) => [o.patch.id, o.patch.fields]);
    expect(out).toEqual([[home.id, { home: false }], [gym.id, { home: true }]]);
  });
});
