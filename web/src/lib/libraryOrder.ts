import { useState, type DragEvent, type KeyboardEvent } from "react";
import { libraryMoved, libraryNeighbor, libraryOrder, isDefaultLibraryOrder } from "@everythingapp/shared";
import { updateFeel, useFeel } from "../feel/store";

/**
 * The Library's areas in the owner's order: one setting for every device, `library_order` in the feel setting
 * (packages/shared `library.ts`). The sidebar's groups and the Library page are drawn in it; an area's header can be
 * dragged to a new place (the others make room as it passes), moved with Alt+Up and Alt+Down, or with Move up and Move
 * down while the Library page's Change order is on.
 */

/** The areas in the order `saved` gives: those it names first, then the rest in their default order. */
export function inLibraryOrder<T extends { id: string }>(areas: readonly T[], saved: readonly string[] | null | undefined): T[] {
  const rank = new Map(libraryOrder(saved).map((id, i) => [id, i]));
  return areas
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (rank.get(x.a.id) ?? 1000 + x.i) - (rank.get(y.a.id) ?? 1000 + y.i))
    .map((x) => x.a);
}

/** Alt+Up moves an area up and Alt+Down down; any other key does nothing (null). */
export function areaKeyDelta(e: { key: string; altKey: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): -1 | 1 | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : null;
}

/** A drag under way: the area dragged, the one it last entered, and the order it shows. */
export interface AreaDragState {
  id: string;
  over: string;
  order: string[];
}

/** The drag starts from the order saved. */
export function dragStart(saved: readonly string[], id: string): AreaDragState {
  return { id, over: id, order: [...saved] };
}

/**
 * The drag enters an area: the one dragged takes its place. It moves again only on entering another area, so a tall
 * open area it has just passed does not swap it back while the pointer is still over it.
 */
export function dragEnter(state: AreaDragState, target: string): AreaDragState {
  if (target === state.over) return state;
  if (target === state.id) return { ...state, over: target };
  return { ...state, over: target, order: libraryMoved(state.order, state.id, target) };
}

/** Move up or down past the area shown next to it: the new setting, or null at either end. */
export function movedBy(saved: readonly string[], shown: readonly string[], id: string, delta: -1 | 1): string[] | null {
  const target = libraryNeighbor(shown, id, delta);
  return target ? libraryMoved(saved, id, target) : null;
}

/** The type a dragged area carries, so a drop of anything else (a task, a file) is not taken for one. */
const AREA_TYPE = "application/x-aeneas-area";

/**
 * The order to draw the areas in (a drag's while one is under way), and what an area's header and its group need to
 * be dragged, dropped on and moved by keyboard. `shown` is the ids of the areas listed, in their order.
 */
export function useAreaOrder() {
  const saved = useFeel().library_order;
  const [drag, setDrag] = useState<AreaDragState | null>(null);
  const order = drag?.order ?? saved;
  const save = (next: string[]) => updateFeel({ library_order: next });
  // Let go, on an area or anywhere else: the order shown is kept, as a list being reordered keeps it.
  const finish = () => {
    if (drag && libraryOrder(drag.order).join() !== libraryOrder(saved).join()) save(drag.order);
    setDrag(null);
  };
  return {
    order,
    dragging: drag?.id ?? null,
    isDefault: isDefaultLibraryOrder(saved),
    sorted: <T extends { id: string }>(areas: readonly T[]) => inLibraryOrder(areas, order),
    move: (id: string, shown: readonly string[], delta: -1 | 1) => {
      const next = movedBy(saved, shown, id, delta);
      if (next) save(next);
    },
    reset: () => save([]),
    /** The header: picked up by a drag, and Alt+Up or Alt+Down moves it. */
    handle: (id: string, shown: readonly string[]) => ({
      draggable: true,
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(AREA_TYPE, id);
        setDrag(dragStart(saved, id));
      },
      onDragEnd: finish,
      onKeyDown: (e: KeyboardEvent) => {
        const delta = areaKeyDelta(e);
        if (!delta) return;
        e.preventDefault();
        const next = movedBy(saved, shown, id, delta);
        if (next) save(next);
      },
    }),
    /** The whole group: a dragged area passing over it takes its place. */
    target: (id: string) => ({
      onDragEnter: (e: DragEvent) => {
        if (!drag || !e.dataTransfer.types.includes(AREA_TYPE)) return;
        e.preventDefault();
        setDrag((d) => (d ? dragEnter(d, id) : d));
      },
      onDragOver: (e: DragEvent) => {
        if (!drag || !e.dataTransfer.types.includes(AREA_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      },
      onDrop: (e: DragEvent) => {
        if (!drag) return;
        e.preventDefault();
        finish();
      },
    }),
  };
}
