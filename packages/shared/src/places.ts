import { z } from "zod";

/**
 * Places (CONTRACT.md, section 2 `place` and the capture's `place_id`, `place`, `location`; section 3, Places; module
 * `places`): where a capture was made, as a saved place the owner picked, the exact spot of one capture they turned it on
 * for, or both. Nothing here looks anything up: no address becomes a position and no position an address. EACore
 * `Places.swift` does what the apps need of this (the guess and the spot's words), with the cases in
 * test/place-cases.json.
 */

export const PlaceFields = z.object({
  name: z.string(),
  /** As typed, never looked up. */
  address: z.string().optional(),
  /** Both or neither: only from a capture's spot saved as a place. */
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
  /** Picked while the device reaches the hub on the home network. */
  home: z.boolean().optional(),
});

/** The spot a device found for one capture, taken only while Include exact location was on. */
export const CaptureLocation = z.object({
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
  accuracy_m: z.number().finite().min(0).max(100_000).optional(),
  at: z.string().min(10).max(40).optional(),
  approximate: z.boolean().optional(),
});
export type CaptureLocation = z.infer<typeof CaptureLocation>;

export const PLACE_NAME_MAX = 60;
export const PLACE_ADDRESS_MAX = 300;
/** How long a choice made on Capture is shown again on the next one. */
export const PLACE_GUESS_MS = 60 * 60_000;
/** How long Save waits for the spot before saving without it. */
export const SPOT_WAIT_MS = 10_000;

export interface PlaceLike {
  id: string;
  deleted_at?: string | null;
  updated_at?: string;
  fields: Record<string, unknown>;
}

const name = (p: PlaceLike) => String(p.fields.name ?? "").replace(/\s+/g, " ").trim();

/** The places that can be picked: not deleted, with a name. */
export function livePlaces<T extends PlaceLike>(places: T[]): T[] {
  return places.filter((p) => !p.deleted_at && name(p).length > 0);
}

/** A place's name as it is shown and written into the diary: one line, trimmed. */
export function placeName(p: PlaceLike): string {
  return name(p);
}

/** The spot as stored: about a meter (5 decimals), the radius a whole meter. */
export function roundSpot(loc: CaptureLocation): CaptureLocation {
  const r = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
  return {
    lat: r(loc.lat, 5),
    lon: r(loc.lon, 5),
    ...(loc.accuracy_m !== undefined ? { accuracy_m: Math.round(loc.accuracy_m) } : {}),
    ...(loc.at ? { at: loc.at } : {}),
    ...(loc.approximate ? { approximate: true } : {}),
  };
}

/** Meters between two positions on the earth (haversine). */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const hasSpot = (p: PlaceLike) => typeof p.fields.lat === "number" && typeof p.fields.lon === "number";

/**
 * The saved place whose spot an exact spot is at: within the device's own radius, at least 100 and at most 300 meters,
 * the nearest. An approximate area is never matched (it is kilometers across).
 */
export function placeNear<T extends PlaceLike>(places: T[], loc: CaptureLocation | undefined): T | null {
  if (!loc || loc.approximate) return null;
  const reach = Math.min(300, Math.max(100, loc.accuracy_m ?? 0));
  let best: { p: T; d: number } | null = null;
  for (const p of livePlaces(places)) {
    if (!hasSpot(p)) continue;
    const d = distanceM(loc, { lat: p.fields.lat as number, lon: p.fields.lon as number });
    if (d <= reach && (!best || d < best.d)) best = { p, d };
  }
  return best?.p ?? null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The saved place the text says the owner was at: its name after "at" ("at the gym", "at home", "at my office" for a
 * place named Office), as whole words, the longest name first. "Going to the gym" names no place: only "at" does.
 */
export function placeInText<T extends PlaceLike>(text: string, places: T[]): T | null {
  const sorted = livePlaces(places).sort((a, b) => name(b).length - name(a).length);
  for (const p of sorted) {
    const words = name(p).split(" ").map(escape).join("\\s+");
    const re = new RegExp(`(?<![\\p{L}\\p{N}])at\\s+(?:(?:the|my|our)\\s+)?${words}(?![\\p{L}\\p{N}])`, "iu");
    if (re.test(text)) return p;
  }
  return null;
}

const fixed = (n: number, d: number) => {
  const s = n.toFixed(d);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
};

/** The spot in words: "45.52310, -122.67650", or for an approximate area "near 45.52, -122.68". */
export function spotWords(loc: CaptureLocation): string {
  return loc.approximate ? `near ${fixed(loc.lat, 2)}, ${fixed(loc.lon, 2)}` : `${fixed(loc.lat, 5)}, ${fixed(loc.lon, 5)}`;
}

/** How close the spot is: "within 8 m", "within 1.2 km", or "an approximate area". */
export function spotAccuracy(loc: CaptureLocation): string {
  if (loc.approximate) return "an approximate area";
  const a = loc.accuracy_m;
  if (a === undefined) return "";
  return a < 1000 ? `within ${Math.max(1, Math.round(a))} m` : `within ${fixed(a / 1000, 1)} km`;
}

/**
 * What a diary line ends with: " (at Gym)", " (at 45.52310, -122.67650)", " (at Gym, 45.52310, -122.67650)",
 * " (near 45.52, -122.68)", " (at Gym, near 45.52, -122.68)"; nothing with neither.
 */
export function whereSuffix(place: string | undefined, loc: CaptureLocation | undefined): string {
  const p = (place ?? "").replace(/\s+/g, " ").trim();
  if (!loc) return p ? ` (at ${p})` : "";
  if (loc.approximate) return p ? ` (at ${p}, ${spotWords(loc)})` : ` (${spotWords(loc)})`;
  return ` (at ${p ? `${p}, ` : ""}${spotWords(loc)})`;
}

/** What Capture's Location remembers on a device: the last choice saved (`id` null for None) and when. */
export interface PlaceChoice {
  id: string | null;
  at: string;
}

/**
 * The place Capture's Location shows when it opens: the choice saved on this device in the last hour (None included),
 * else the home place while the device reaches the hub on the home network, else none. A chosen place deleted since
 * counts as no choice.
 */
export function placeGuess<T extends PlaceLike>(input: { places: T[]; last: PlaceChoice | null; onHome: boolean; now: Date }): string | null {
  const live = livePlaces(input.places);
  const { last, now } = input;
  if (last) {
    const at = Date.parse(last.at);
    const age = now.getTime() - at;
    // A choice from the future (a clock moved back) is not trusted past a few minutes.
    if (!Number.isNaN(at) && age < PLACE_GUESS_MS && age > -5 * 60_000) {
      if (last.id === null) return null;
      if (live.some((p) => p.id === last.id)) return last.id;
    }
  }
  if (!input.onHome) return null;
  const home = live.filter((p) => p.fields.home === true).sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
  return home[0]?.id ?? null;
}

/** A capture that goes to the work space keeps no place and no spot. */
export function isWorkCapture(text: string): boolean {
  return /^\s*work:/i.test(text);
}

/** OpenStreetMap at the spot, for Open in Maps outside Apple devices: the position goes there only on that tap. */
export function osmUrl(loc: { lat: number; lon: number }): string {
  const lat = fixed(loc.lat, 5);
  const lon = fixed(loc.lon, 5);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
}

/** What a place's name and address may be (the editor checks before it saves, as the hub does). */
export function placeIssue(fields: { name?: string; address?: string }): string | null {
  const n = (fields.name ?? "").trim();
  if (!n) return "Give the place a name.";
  if (n.length > PLACE_NAME_MAX) return `Keep the name to ${PLACE_NAME_MAX} characters.`;
  if (/[\r\n]/.test(n)) return "Keep the name on one line.";
  if ((fields.address ?? "").length > PLACE_ADDRESS_MAX) return `Keep the address to ${PLACE_ADDRESS_MAX} characters.`;
  return null;
}
