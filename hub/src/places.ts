import type { Entity } from "@everythingapp/shared";
import { PLACE_ADDRESS_MAX, PLACE_NAME_MAX, isWorkCapture, livePlaces, placeInText, placeName, placeNear, roundSpot, spotWords, whereSuffix, type CaptureLocation } from "@everythingapp/shared";
import type { Hub } from "./hub.js";
import type { Store } from "./store.js";
import { errCode } from "./logsafe.js";

/**
 * Places (CONTRACT.md, section 3, Places; module `places`): where a capture was made. The hub gives a capture the name of
 * the place picked for it, or finds one (a saved spot near its exact spot, or "at <place>" in its words), and the diary
 * line says where it was. Nothing is looked up anywhere.
 */

const PLACES = "places" as const;

/** The live saved places. */
export function savedPlaces(store: Store): Entity[] {
  return livePlaces(store.list({ kind: "place", space: "personal", limit: 10_000 }));
}

/** The capture's spot as stored, or undefined for none or one that is not a position. */
export function spotOf(capture: Entity): CaptureLocation | undefined {
  const l = capture.fields.location as Partial<CaptureLocation> | undefined;
  if (!l || typeof l !== "object" || typeof l.lat !== "number" || typeof l.lon !== "number") return undefined;
  return l as CaptureLocation;
}

/**
 * Where a capture being sorted was made, as the fields to write on it: the place picked (its name now), else a saved
 * place at its spot, else a place its words say it was at. A work capture, or any while Places is off, keeps neither a
 * place nor a spot (`null` clears them).
 */
export function whereFields(hub: Hub, capture: Entity): Record<string, unknown> {
  const f = capture.fields;
  const had = f.place_id !== undefined || f.place !== undefined || f.location !== undefined;
  if (!hub.modules.on(PLACES) || isWorkCapture(String(f.text ?? ""))) return had ? { place_id: null, place: null, location: null } : {};
  const places = savedPlaces(hub.store);
  const spot = spotOf(capture);
  const picked = typeof f.place_id === "string" ? places.find((p) => p.id === f.place_id) : undefined;
  const found = picked ?? placeNear(places, spot) ?? placeInText(String(f.text ?? ""), places) ?? undefined;
  const out: Record<string, unknown> = {};
  if (found) {
    out.place_id = found.id;
    out.place = placeName(found);
  } else if (f.place_id !== undefined || f.place !== undefined) {
    // A place deleted before the capture arrived: no place, rather than an id that leads nowhere.
    out.place_id = null;
    out.place = null;
  }
  if (f.location !== undefined && !spot) out.location = null;
  return out;
}

/** The diary line's ending for a capture as sorted: " (at Gym)", " (at 45.52310, -122.67650)" and so on. */
export function captureWhere(capture: Entity): string {
  const place = typeof capture.fields.place === "string" ? capture.fields.place : undefined;
  return whereSuffix(place, spotOf(capture));
}

/** A capture's fields from `POST /capture`: the spot kept to about a meter, neither kept while Places is off. */
export function postedWhere(hub: Hub, body: { place_id?: string; location?: CaptureLocation; text: string }): Record<string, unknown> {
  if (!hub.modules.on(PLACES) || isWorkCapture(body.text)) return {};
  // Only a live place is kept: a capture saved without sorting (`auto` off) is never sorted to drop one that is not.
  const live = body.place_id ? savedPlaces(hub.store).some((p) => p.id === body.place_id) : false;
  return {
    ...(live ? { place_id: body.place_id } : {}),
    ...(body.location ? { location: roundSpot(body.location) } : {}),
  };
}

/** For the filer: where the capture was made, in words, or nothing. */
export function whereForFiler(store: Store, capture: Entity): string | undefined {
  const spot = spotOf(capture);
  const name = typeof capture.fields.place === "string" ? capture.fields.place : undefined;
  if (!name && !spot) return undefined;
  const place = typeof capture.fields.place_id === "string" ? store.get(capture.fields.place_id) : null;
  const address = place && !place.deleted_at && typeof place.fields.address === "string" ? place.fields.address.trim() : "";
  const parts = [name ? `at their saved place "${name}"${address ? ` (address: ${address})` : ""}` : "", spot ? (spot.approximate ? `somewhere ${spotWords(spot)} (an approximate area)` : `at the exact spot ${spotWords(spot)}`) : ""].filter(Boolean);
  return parts.join(", ");
}

/**
 * Every write of a place, by any route: the name one trimmed line of at most 60 characters, the address at most 300,
 * a spot both or neither, and `home` on one place only (setting it takes it off the others).
 */
export function installPlaces(hub: Hub): void {
  const healing = new Set<string>();
  hub.store.afterWrite((e, prev) => {
    if (e.kind !== "place" || healing.has(e.id) || e.deleted_at) return;
    healing.add(e.id);
    try {
      const f = e.fields;
      const fix: Record<string, unknown> = {};
      const name = String(f.name ?? "").replace(/\s+/g, " ").trim().slice(0, PLACE_NAME_MAX);
      if (name !== f.name) fix.name = name;
      if (typeof f.address === "string" && f.address.length > PLACE_ADDRESS_MAX) fix.address = f.address.slice(0, PLACE_ADDRESS_MAX);
      if ((typeof f.lat === "number") !== (typeof f.lon === "number")) { fix.lat = null; fix.lon = null; }
      if (Object.keys(fix).length) hub.store.patch(e.id, fix);
      if (f.home === true && prev?.fields.home !== true) {
        for (const other of hub.store.list({ kind: "place", limit: 10_000 })) {
          if (other.id === e.id || other.deleted_at || other.fields.home !== true) continue;
          healing.add(other.id);
          try { hub.store.patch(other.id, { home: false }); } finally { healing.delete(other.id); }
        }
      }
    } catch (err) {
      console.error(`[places] could not put a place right: ${errCode(err)}`);
    } finally {
      healing.delete(e.id);
    }
  });
}
