import { describe, expect, it } from "vitest";
import { areaKeyDelta, dragEnter, dragStart, inLibraryOrder, movedBy } from "./libraryOrder";
import { AREAS } from "../components/Shell";
import { cleanPatch, viewFrom } from "../feel/prefs";

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("the Library's order on the web", () => {
  it("draws the areas in the order saved, the rest after them in their default order", () => {
    expect(ids(inLibraryOrder(AREAS, []))).toEqual(["plan", "notes", "people", "media", "body_home", "life_admin", "making", "tech"]);
    expect(ids(inLibraryOrder(AREAS, ["tech", "garden", "people"]))).toEqual(["tech", "people", "plan", "notes", "media", "body_home", "life_admin", "making"]);
    // Areas with nothing shown (their modules off) are left out before ordering; the rest keep their places.
    const some = AREAS.filter((a) => ["plan", "tech", "making"].includes(a.id));
    expect(ids(inLibraryOrder(some, ["making", "media", "tech"]))).toEqual(["making", "tech", "plan"]);
  });

  it("moves an area live as a drag passes over the others, and only once per area entered", () => {
    let d = dragStart([], "tech");
    d = dragEnter(d, "making");
    expect(d.order.slice(-2)).toEqual(["tech", "making"]);
    // Still over Making (a tall open area) after it moved: nothing swaps back.
    expect(dragEnter(d, "making")).toBe(d);
    d = dragEnter(d, "tech");
    d = dragEnter(d, "plan");
    expect(d.order.slice(0, 2)).toEqual(["tech", "plan"]);
    // Back down onto Plan's old neighbor: it lands after it.
    d = dragEnter(d, "notes");
    expect(d.order.slice(0, 3)).toEqual(["plan", "notes", "tech"]);
  });

  it("moves an area up or down past the one shown next to it, and not past either end", () => {
    const shown = ["plan", "notes", "tech"];
    // People, Media and the rest are off on this device: Tech passes Notes, the area shown above it.
    expect(movedBy([], shown, "tech", -1)).toEqual(["plan", "tech", "notes", "people", "media", "body_home", "life_admin", "making"]);
    expect(movedBy([], shown, "notes", -1)!.slice(0, 2)).toEqual(["notes", "plan"]);
    expect(movedBy([], shown, "plan", -1)).toBeNull();
    expect(movedBy([], shown, "tech", 1)).toBeNull();
  });

  it("takes Alt+Up and Alt+Down, and nothing else", () => {
    expect(areaKeyDelta({ key: "ArrowUp", altKey: true })).toBe(-1);
    expect(areaKeyDelta({ key: "ArrowDown", altKey: true })).toBe(1);
    expect(areaKeyDelta({ key: "ArrowDown", altKey: false })).toBeNull();
    expect(areaKeyDelta({ key: "ArrowDown", altKey: true, shiftKey: true })).toBeNull();
    expect(areaKeyDelta({ key: "Enter", altKey: true })).toBeNull();
  });

  it("keeps the order in the feel setting, and drops one that breaks a rule", () => {
    expect(viewFrom({}).library_order).toEqual([]);
    expect(viewFrom({ library_order: ["tech", "plan"] }).library_order).toEqual(["tech", "plan"]);
    expect(viewFrom({ library_order: ["tech", "tech"] }).library_order).toEqual([]);
    expect(cleanPatch({ library_order: "tech" })).toEqual({});
  });
});
