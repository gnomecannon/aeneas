import { describe, expect, it } from "vitest";
import { placeGuess, roundSpot } from "@everythingapp/shared";
import {
  PLACE_CHOICE_KEY, SPOT_DENIED, SPOT_NOT_FOUND, captureWhere, homeNetworkAddress, keepPlaceChoice, keepSpotNoticeSeen, lastPlaceChoice,
  onHomeNetwork, otherHomes, placesSummary, savedWithoutSpot, sortedPlaces, spotFound, spotFromPosition, spotNoticeSeen, spotReason, spotSwitchLabel,
} from "./places";
import { spotNotice } from "./mealsTax";

/** A stand-in for localStorage. */
const store = () => {
  const kept = new Map<string, string>();
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};

const place = (id: string, name: string, extra: Record<string, unknown> = {}, deleted_at: string | null = null) => ({ id, deleted_at, updated_at: "2026-12-01T10:00:00.000Z", fields: { name, ...extra } });

describe("the home network, for the place chip's guess", () => {
  it("a browser opened at a private IPv4 address or a .local name is at home", () => {
    for (const url of ["http://192.168.1.20:8787", "https://10.0.0.5", "http://172.16.0.1:8787", "http://172.31.255.254", "http://hub.local:8787", "http://Core.LOCAL."]) {
      expect(homeNetworkAddress(url), url).toBe(true);
    }
  });
  it("never a Tailscale address, a public one or another name", () => {
    for (const url of ["http://100.64.0.1:8787", "http://100.101.102.103", "https://core.tail1234.ts.net", "http://172.32.0.1", "http://172.15.9.9", "http://192.169.1.1",
      "https://hub.example.com", "http://core:8787", "http://8.8.8.8", "http://192.168.1.300", "not an address", ""]) {
      expect(homeNetworkAddress(url), url).toBe(false);
    }
  });
  it("the Windows and Android apps go by the router's route, never the address", () => {
    expect(onHomeNetwork({ app: true, route: "home", hubUrl: "https://core.tail1234.ts.net" })).toBe(true);
    expect(onHomeNetwork({ app: true, route: "tailscale", hubUrl: "http://192.168.1.20:8787" })).toBe(false);
    expect(onHomeNetwork({ app: true, route: null, hubUrl: "http://192.168.1.20:8787" })).toBe(false);
    expect(onHomeNetwork({ app: false, route: null, hubUrl: "http://192.168.1.20:8787" })).toBe(true);
    expect(onHomeNetwork({ app: false, route: null, hubUrl: "https://core.tail1234.ts.net" })).toBe(false);
  });
});

describe("the chip's last choice on this device", () => {
  it("is kept as { id, at } and read back, No place included", () => {
    const s = store();
    expect(lastPlaceChoice(s)).toBeNull();
    keepPlaceChoice("p-gym", new Date("2026-12-07T11:40:00.000Z"), s);
    expect(JSON.parse(s.kept.get(PLACE_CHOICE_KEY)!)).toEqual({ id: "p-gym", at: "2026-12-07T11:40:00.000Z" });
    expect(lastPlaceChoice(s)).toEqual({ id: "p-gym", at: "2026-12-07T11:40:00.000Z" });
    keepPlaceChoice(null, new Date("2026-12-07T11:50:00.000Z"), s);
    expect(lastPlaceChoice(s)).toEqual({ id: null, at: "2026-12-07T11:50:00.000Z" });
  });
  it("leads the guess: shown again within the hour, then the home place while at home", () => {
    const s = store();
    const places = [place("p-home", "Home", { home: true }), place("p-gym", "Gym")];
    keepPlaceChoice("p-gym", new Date("2026-12-07T11:40:00.000Z"), s);
    expect(placeGuess({ places, last: lastPlaceChoice(s), onHome: true, now: new Date("2026-12-07T12:00:00.000Z") })).toBe("p-gym");
    expect(placeGuess({ places, last: lastPlaceChoice(s), onHome: true, now: new Date("2026-12-07T12:41:00.000Z") })).toBe("p-home");
  });
  it("anything else kept there, or closed storage, is no choice", () => {
    const s = store();
    for (const bad of ["{", "42", '{"id":5,"at":"2026-12-07T11:40:00.000Z"}', '{"id":"p"}', "null"]) {
      s.setItem(PLACE_CHOICE_KEY, bad);
      expect(lastPlaceChoice(s), bad).toBeNull();
    }
    expect(lastPlaceChoice(null)).toBeNull();
    const closed = { getItem: () => { throw new Error("closed"); }, setItem: () => { throw new Error("closed"); } };
    expect(lastPlaceChoice(closed)).toBeNull();
    expect(() => keepPlaceChoice("p", new Date(), closed)).not.toThrow();
  });
});

describe("whose service finds the spot, said once (privacy rule 16)", () => {
  const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36";
  const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15";
  it("names the company first, and says the spot goes to the hub only, for this one capture", () => {
    expect(spotNotice(null, CHROME)).toBe("Your browser works out where you are, and it may ask Google's location service to do that. The exact spot then goes to your hub only, for this one capture.");
    expect(spotNotice("windows", CHROME)).toContain("Windows works out where you are, and it may ask Microsoft's location service");
    expect(spotNotice("android", ANDROID)).toContain("Android works out where you are, and it may ask Google's location service");
    expect(spotNotice(null, SAFARI)).toContain("your browser's location service");
    for (const app of [null, "windows", "android"] as const) expect(spotNotice(app, CHROME)).not.toMatch(/[\u2013\u2014]/);
  });
  it("is remembered on the device once agreed to", () => {
    const s = store();
    expect(spotNoticeSeen(s)).toBe(false);
    keepSpotNoticeSeen(s);
    expect(spotNoticeSeen(s)).toBe(true);
  });
});

describe("the switch names this device", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
  const ipad = "Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
  const pixel = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36";
  const tablet = "Mozilla/5.0 (Linux; Android 16; SM-X920) AppleWebKit/537.36 Chrome/142.0 Safari/537.36";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/142.0 Safari/537.36";
  it("Phone, iPad, Tablet or Computer", () => {
    expect(spotSwitchLabel({ android: true, windows: false, ua: tablet })).toBe("Use Phone Location");
    expect(spotSwitchLabel({ android: false, windows: true, ua: mac })).toBe("Use Computer Location");
    expect(spotSwitchLabel({ android: false, windows: false, ua: iphone })).toBe("Use Phone Location");
    expect(spotSwitchLabel({ android: false, windows: false, ua: ipad })).toBe("Use iPad Location");
    expect(spotSwitchLabel({ android: false, windows: false, ua: pixel })).toBe("Use Phone Location");
    expect(spotSwitchLabel({ android: false, windows: false, ua: tablet })).toBe("Use Tablet Location");
    expect(spotSwitchLabel({ android: false, windows: false, ua: mac })).toBe("Use Computer Location");
  });
});

describe("Use Phone Location's words and the spot it sends", () => {
  it("rounds the browser's position to about a meter, with when it was found", () => {
    const loc = spotFromPosition({ coords: { latitude: 45.523104321, longitude: -122.676498765, accuracy: 7.6 }, timestamp: Date.parse("2026-12-07T12:00:00.000Z") });
    expect(loc).toEqual({ lat: 45.5231, lon: -122.6765, accuracy_m: 8, at: "2026-12-07T12:00:00.000Z" });
    expect(spotFound(loc!)).toBe("Exact spot, within 8 m");
    expect(spotFound({ lat: 1, lon: 2, accuracy_m: 1500 })).toBe("Exact spot, within 1.5 km");
  });
  it("a position the hub would refuse is no spot", () => {
    expect(spotFromPosition({ coords: { latitude: 45.5, longitude: -122.6, accuracy: 250_000 }, timestamp: Date.now() })).toBeNull();
    expect(spotFromPosition({ coords: { latitude: Number.NaN, longitude: -122.6, accuracy: 5 }, timestamp: Date.now() })).toBeNull();
  });
  it("says why there is none", () => {
    expect(spotReason(1)).toBe(SPOT_DENIED);
    expect(spotReason(2)).toBe(SPOT_NOT_FOUND);
    expect(spotReason(3)).toBe(SPOT_NOT_FOUND);
    expect(savedWithoutSpot(SPOT_DENIED)).toBe("Saved without the exact spot: Location is off for this site.");
  });
  it("a work capture sends neither a place nor a spot", () => {
    const loc = { lat: 45.523104, lon: -122.676498, accuracy_m: 7.6 };
    expect(captureWhere("work: call the vendor", { placeId: "p-gym", location: loc })).toEqual({});
    expect(captureWhere("  Work: standup notes", { placeId: "p-gym" })).toEqual({});
    expect(captureWhere("parked by the stairs", { placeId: "p-gym", location: loc })).toEqual({ place_id: "p-gym", location: roundSpot(loc) });
    expect(captureWhere("parked by the stairs", { placeId: null, location: null })).toEqual({});
  });
});

describe("the places as lists show them", () => {
  const places = [place("p-gym", "Gym"), place("p-home", "Home", { home: true }), place("p-office", "office"), place("p-cafe", "Cafe", {}, "2026-12-04T10:00:00.000Z"), place("p-blank", "  ")];
  it("the home place first, then by name, without deleted or nameless ones", () => {
    expect(sortedPlaces(places).map((p) => p.id)).toEqual(["p-home", "p-gym", "p-office"]);
  });
  it("Settings sums them up in a line", () => {
    expect(placesSummary([])).toBe("None yet");
    expect(placesSummary([place("p-home", "Home", { home: true })])).toBe("Home");
    expect(placesSummary(places.slice(0, 2))).toBe("Home and Gym");
    expect(placesSummary(places)).toBe("Home, Gym and office");
    expect(placesSummary([...places, place("p-park", "Park")])).toBe("Home, Gym and 2 more");
  });
  it("setting home on one place takes it off the others", () => {
    const two = [place("p-home", "Home", { home: true }), place("p-flat", "Old flat", { home: true }), place("p-gym", "Gym"), place("p-gone", "Gone", { home: true }, "2026-12-04T10:00:00.000Z")];
    expect(otherHomes(two, "p-gym").map((p) => p.id)).toEqual(["p-home", "p-flat"]);
    expect(otherHomes(two, "p-home").map((p) => p.id)).toEqual(["p-flat"]);
  });
});
