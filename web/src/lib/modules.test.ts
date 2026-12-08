import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isOn, moduleOfScreen, SCREEN_MODULE } from "./modules";
import { screenId } from "./bar";
import { AREAS } from "../components/Shell";
import { GONE_KINDS, LIBRARY_AREAS } from "@everythingapp/shared";

// The hub's module ids (hub/src/modules.ts). A screen naming any other id would never be hidden.
const HUB_IDS = ["places", "renewals", "dashboard", "homelab", "projects", "music", "wiki", "images", "quiz", "health", "pet", "food", "sensors", "games", "films", "apple_music", "calc", "mail_inbox", "web", "reference", "words"];
const CORE = ["/inbox", "/tasks", "/week", "/notes", "/memory", "/people", "/lists"];

describe("modules", () => {
  it("maps every Library screen to a hub module or the core", () => {
    for (const id of Object.values(SCREEN_MODULE)) expect(HUB_IDS).toContain(id);
    for (const item of AREAS.flatMap((a) => a.items)) {
      if (CORE.includes(item.path)) expect(moduleOfScreen(item.path)).toBeUndefined();
      else expect(moduleOfScreen(item.path), item.path).toBeDefined();
    }
  });

  it("finds the module of a screen's sub-paths by the longest match", () => {
    expect(moduleOfScreen("/lists/abc")).toBeUndefined();
    expect(moduleOfScreen("/hosts/core")).toBe("homelab");
    expect(moduleOfScreen("/petition")).toBeUndefined();
  });

  it("counts a module as on until the hub says otherwise", () => {
    expect(isOn(null, "pet")).toBe(true);
    expect(isOn([{ id: "pet", title: "Pet", summary: "", group: "Body and home", on: false }], "pet")).toBe(false);
    expect(isOn([{ id: "pet", title: "Pet", summary: "", group: "Body and home", on: false }], "food")).toBe(true);
    expect(isOn([], undefined)).toBe(true);
    // Music shows only once the hub lists it as on: a hub from before it has no Music to switch on.
    expect(isOn([], "apple_music")).toBe(false);
    expect(isOn(null, "apple_music")).toBe(false);
    expect(isOn([{ id: "apple_music", title: "Music", summary: "", group: "Media", on: true }], "apple_music")).toBe(true);
    // Places too: off for a new hub, and a hub from before it keeps no place, so Capture shows no place chip there.
    expect(isOn([], "places")).toBe(false);
    expect(isOn(null, "places")).toBe(false);
    expect(isOn([{ id: "places", title: "Places", summary: "", group: "On your devices", on: true }], "places")).toBe(true);
    expect(moduleOfScreen("/settings/places")).toBe("places");
    // Word of the day too: a hub from before it has no /words, so Today draws no card for it there.
    expect(isOn([], "words")).toBe(false);
    expect(isOn(null, "words")).toBe(false);
    expect(isOn([{ id: "words", title: "Word of the day", summary: "", group: "Notes", on: true }], "words")).toBe(true);
    expect(moduleOfScreen("/settings/words")).toBe("words");
  });

  it("has the Library areas of every client, each module's screens in the area the hub names (CONTRACT.md, Modules)", () => {
    const root = path.join(__dirname, "../../..");
    expect(AREAS.map((a) => a.title)).toEqual(["Plan", "Notes", "People", "Media", "Body and home", "Life admin", "Making", "Tech"]);
    // The hub's module list: each module's group is the area its screens are in.
    const hub = fs.readFileSync(path.join(root, "hub/src/modules.ts"), "utf8");
    const group = new Map([...hub.matchAll(/\{ id: "([a-z_]+)",.*?group: "([^"]+)"/g)].map((m) => [m[1], m[2]]));
    expect(group.get("music")).toBe("Making");
    for (const a of AREAS) for (const i of a.items) {
      const m = moduleOfScreen(i.path);
      if (m) expect(group.get(m), i.path).toBe(a.title);
    }
    // The Apple app's Library (and the iPad and Mac sidebar): the same areas with the same screens, in the same order.
    const swift = fs.readFileSync(path.join(root, "apple/EverythingApp/AppModel.swift"), "utf8");
    // Each area also has the id the Library's order names it by (packages/shared LIBRARY_AREAS), the same everywhere.
    const apple = [...swift.matchAll(/LibraryArea\(id: "([^"]+)", title: "([^"]+)", sections: \[([^\]]*)\]\)/g)]
      .map((m) => ({ id: m[1], title: m[2], ids: m[3].split(",").map((x) => x.trim().replace(/^\./, "")) }));
    expect(apple).toEqual(AREAS.map((a) => ({ id: a.id, title: a.title, ids: a.items.map((i) => screenId(i.path)) })));
    expect(AREAS.map((a) => ({ id: a.id, title: a.title }))).toEqual(LIBRARY_AREAS.map((a) => ({ id: a.id, title: a.title })));
  });

  it("shows no item of a kind whose module was taken out, on the Apple apps either (Job search, 2026-11-25)", () => {
    expect([...GONE_KINDS]).toEqual(["application"]);
    expect(moduleOfScreen("/lists/jobs")).toBeUndefined();
    const swift = fs.readFileSync(path.join(__dirname, "../../../apple/Packages/EACore/Sources/EACore/Entity.swift"), "utf8");
    const gone = /public static let gone: Set<Kind> = \[([^\]]*)\]/.exec(swift);
    expect(gone, "Kind.gone in Entity.swift").toBeTruthy();
    expect([...gone![1].matchAll(/\.(\w+)/g)].map((m) => m[1])).toEqual([...GONE_KINDS]);
  });
});
