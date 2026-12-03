/**
 * The order of the Library's areas (Plan, Notes, People...): one setting for every device, `library_order` in the feel
 * setting (CONTRACT.md, Feel). The hub checks it with `readLibraryOrder`; the web client draws and reorders its sidebar
 * groups and Library by it. The Apple apps carry the same rules in EACore `LibraryOrder.swift`, and both sides read the
 * cases in test/library-order-cases.json, so every device puts the areas in the same order.
 */

/** Every area, by id, in the order the Library has by default, with the name it shows. */
export const LIBRARY_AREAS = [
  { id: "plan", title: "Plan" },
  { id: "notes", title: "Notes" },
  { id: "people", title: "People" },
  { id: "media", title: "Media" },
  { id: "body_home", title: "Body and home" },
  { id: "life_admin", title: "Life admin" },
  { id: "making", title: "Making" },
  { id: "tech", title: "Tech" },
] as const;
export type LibraryAreaId = (typeof LIBRARY_AREAS)[number]["id"];

/** The area ids in their default order. */
export const LIBRARY_AREA_IDS: readonly string[] = LIBRARY_AREAS.map((a) => a.id);

/** How many ids the setting may hold: room for areas a newer app may add. */
export const LIBRARY_ORDER_MAX = 40;

/** An area id as the setting takes it: a letter, then letters, digits, `_` or `-`, 40 at most. It need not be one this build knows. */
export function isLibraryAreaId(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(v);
}

/**
 * The setting from an unknown value (a request, a file, a cached copy), or null when it breaks a rule: a list of at most
 * 40 area ids, each named once. An id this build does not know is kept: a newer app may have put it there, and it is
 * only skipped when the Library is drawn.
 */
export function readLibraryOrder(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > LIBRARY_ORDER_MAX || !raw.every(isLibraryAreaId) || new Set(raw).size !== raw.length) return null;
  return [...raw];
}

/**
 * The areas in the order to draw them: the ones the setting names, in its order, then every area it leaves out (one
 * added after the order was saved) in its default order. Ids this build does not know are skipped. `known` is the
 * default order, there for tests.
 */
export function libraryOrder(saved: readonly string[] | null | undefined, known: readonly string[] = LIBRARY_AREA_IDS): string[] {
  const named = (saved ?? []).filter((id, i, all) => known.includes(id) && all.indexOf(id) === i);
  return [...named, ...known.filter((id) => !named.includes(id))];
}

/** Whether the setting draws the areas in their default order. */
export function isDefaultLibraryOrder(saved: readonly string[] | null | undefined, known: readonly string[] = LIBRARY_AREA_IDS): boolean {
  return libraryOrder(saved, known).join() === known.join();
}

/**
 * The setting after a drag: `id` takes the place of `target`, and the areas between move over one, as a list being
 * reordered does (dragged down, it lands after the target; dragged up, before it). Every known area is named in the
 * result, and an id this build does not know keeps its place, so a newer app's area is not lost. An id or target the
 * order does not hold changes nothing.
 */
export function libraryMoved(saved: readonly string[] | null | undefined, id: string, target: string, known: readonly string[] = LIBRARY_AREA_IDS): string[] {
  const kept = (saved ?? []).filter((x, i, all) => isLibraryAreaId(x) && all.indexOf(x) === i);
  const full = [...kept, ...known.filter((x) => !kept.includes(x))];
  const from = full.indexOf(id);
  const to = full.indexOf(target);
  if (from >= 0 && to >= 0 && from !== to) full.splice(to, 0, full.splice(from, 1)[0]);
  // Past the limit (a setting full of a newer app's areas) the unknown ones at the end go first, so it still fits.
  for (let i = full.length - 1; full.length > LIBRARY_ORDER_MAX && i >= 0; i--) if (!known.includes(full[i])) full.splice(i, 1);
  return full;
}

/**
 * The area Move up (`delta` -1) or Move down (+1) passes: the one before or after `id` among the areas shown, or null
 * at either end. An area with nothing shown on this device is skipped, so each move changes what you see.
 */
export function libraryNeighbor(shown: readonly string[], id: string, delta: -1 | 1): string | null {
  const at = shown.indexOf(id);
  if (at < 0) return null;
  return shown[at + delta] ?? null;
}
