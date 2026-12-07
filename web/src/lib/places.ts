import { CaptureLocation, isWorkCapture, livePlaces, placeName, roundSpot, spotAccuracy, type PlaceChoice, type PlaceLike } from "@everythingapp/shared";
import type { RouteName } from "../sync/route";

/**
 * Places on this device (CONTRACT.md, section 3, Places; packages/shared `places.ts` has the rules every client
 * shares): whether it reaches the hub on the home network, the last choice of Capture's Location, and the words of
 * its Use Phone Location switch.
 */

/** Capture's Location line: "Location", then the place the capture goes with, or None. */
export const LOCATION = "Location";
export const NO_LOCATION = "None";

/**
 * This device in the switch's name: "Use Phone Location" in the Android app and in a phone's browser, "Use iPad
 * Location" or "Use Tablet Location" on those, else "Use Computer Location" (the Windows app, a computer's browser).
 */
export function spotSwitchLabel(input: { android: boolean; windows: boolean; ua: string }): string {
  const ua = input.ua;
  const device = input.android ? "Phone"
    : input.windows ? "Computer"
    : /iPhone|iPod/.test(ua) ? "Phone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Phone" : "Tablet")
    : "Computer";
  return `Use ${device} Location`;
}

/** Where this device keeps Location's last choice, `{ id, at }` (`id` null for None). */
export const PLACE_CHOICE_KEY = "ea.places.last";
/** Set once the person has read whose service finds the spot and said Use my location (privacy rule 16). */
export const SPOT_NOTICE_KEY = "ea.places.locationNotice";

/** What the choice is kept in: localStorage in the app, a stand-in in tests. */
export type PlaceStore = Pick<Storage, "getItem" | "setItem">;

function localStore(): PlaceStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Location's choice saved last on this device, or null when there is none (or storage is closed, as in a private window). */
export function lastPlaceChoice(store: PlaceStore | null = localStore()): PlaceChoice | null {
  try {
    const v = JSON.parse(store?.getItem(PLACE_CHOICE_KEY) ?? "null") as unknown;
    if (!v || typeof v !== "object") return null;
    const { id, at } = v as Record<string, unknown>;
    if ((id !== null && typeof id !== "string") || typeof at !== "string") return null;
    return { id, at };
  } catch {
    return null;
  }
}

/** Keep Location's choice as a capture is saved, so the next Capture within the hour shows it again. */
export function keepPlaceChoice(id: string | null, at: Date = new Date(), store: PlaceStore | null = localStore()): void {
  try {
    store?.setItem(PLACE_CHOICE_KEY, JSON.stringify({ id, at: at.toISOString() } satisfies PlaceChoice));
  } catch {
    /* private mode: the chip guesses afresh next time */
  }
}

export function spotNoticeSeen(store: PlaceStore | null = localStore()): boolean {
  try {
    return store?.getItem(SPOT_NOTICE_KEY) === "yes";
  } catch {
    return false;
  }
}

export function keepSpotNoticeSeen(store: PlaceStore | null = localStore()): void {
  try {
    store?.setItem(SPOT_NOTICE_KEY, "yes");
  } catch {
    /* private mode: the notice shows again next time */
  }
}

/**
 * Whether a browser opened the hub at an address on the home network: a private IPv4 address (10/8, 172.16/12,
 * 192.168/16) or a `.local` name. A Tailscale address (100.64/10, a `.ts.net` name) reaches the hub from anywhere, so it
 * never counts, and neither does any other name.
 */
export function homeNetworkAddress(hubUrl: string): boolean {
  let host = "";
  try {
    host = new URL(hubUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (/\.local\.?$/.test(host)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Whether this device reaches the hub on the home network, for the chip's guess: in the Windows and Android apps the
 * router's home route; in a browser, the address it was opened at (`homeNetworkAddress`).
 */
export function onHomeNetwork(o: { app: boolean; route: RouteName | null; hubUrl: string }): boolean {
  return o.app ? o.route === "home" : homeNetworkAddress(o.hubUrl);
}

/** The places in the order every list shows them: the home place first, then by name. */
export function sortedPlaces<T extends PlaceLike>(places: T[]): T[] {
  return livePlaces(places).sort((a, b) => Number(b.fields.home === true) - Number(a.fields.home === true) || placeName(a).localeCompare(placeName(b), undefined, { sensitivity: "base" }));
}

/** The Settings row's line: "None yet", "Home", "Home and Gym", "Home, Gym and Office", "Home, Gym and 2 more". */
export function placesSummary(places: PlaceLike[]): string {
  const names = sortedPlaces(places).map(placeName);
  if (!names.length) return "None yet";
  if (names.length === 1) return names[0];
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/**
 * The other places to take `home` off when one gets it: at most one place is picked at home, and the hub does the
 * same, but the client clears them in the same change so no screen shows two.
 */
export function otherHomes<T extends PlaceLike>(places: T[], id: string): T[] {
  return places.filter((p) => p.id !== id && !p.deleted_at && p.fields.home === true);
}

/** What Use Phone Location says while it waits for the device, and why there is no spot when there is none. */
export const SPOT_FINDING = "Finding where you are";
export const SPOT_NO_API = "This browser cannot share a location.";
export const SPOT_DENIED = "Location is off for this site.";
export const SPOT_NOT_FOUND = "Could not find where you are.";

/** Why the position could not be had, from a GeolocationPositionError's code (1 denied, 2 unavailable, 3 timeout). */
export function spotReason(code: number): string {
  return code === 1 ? SPOT_DENIED : SPOT_NOT_FOUND;
}

/**
 * The spot as it is sent, from what the browser found: to about a meter (`roundSpot`). Null when it is not a position
 * the hub keeps, such as a radius over 100 km, which a capture would be refused for.
 */
export function spotFromPosition(pos: { coords: { latitude: number; longitude: number; accuracy: number }; timestamp: number }): CaptureLocation | null {
  const at = Number.isFinite(pos.timestamp) ? new Date(pos.timestamp).toISOString() : new Date().toISOString();
  const loc = roundSpot({ lat: pos.coords.latitude, lon: pos.coords.longitude, ...(Number.isFinite(pos.coords.accuracy) ? { accuracy_m: pos.coords.accuracy } : {}), at });
  return CaptureLocation.safeParse(loc).success ? loc : null;
}

/** The switch's line once the spot is found: "Exact spot, within 8 m". */
export function spotFound(loc: CaptureLocation): string {
  const how = spotAccuracy(loc);
  return how ? `Exact spot, ${how}` : "Exact spot";
}

/** Said with the saved capture when the switch was on but no spot came. */
export const savedWithoutSpot = (reason: string) => `Saved without the exact spot: ${reason}`;

/**
 * What a capture says about where it was made, as `POST /capture` takes it and as a capture kept on this device stores
 * it: the place picked and the spot, never on a work capture.
 */
export function captureWhere(text: string, where: { placeId?: string | null; location?: CaptureLocation | null }): { place_id?: string; location?: CaptureLocation } {
  if (isWorkCapture(text)) return {};
  return {
    ...(where.placeId ? { place_id: where.placeId } : {}),
    ...(where.location ? { location: roundSpot(where.location) } : {}),
  };
}
