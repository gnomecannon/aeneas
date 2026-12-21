import { useEffect, useRef, useState, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { swipeLock } from "../lib/mail";

/** How far the front slides to show Delete, in px. */
const WIDTH = 88;

/**
 * A row that slides left on a touch screen to show Delete behind it, as rows do on the iPhone: let go past half of
 * Delete's width and it stays open; a tap on Delete deletes, a swipe back or a tap anywhere else closes it. A mouse
 * never swipes (Select and Edit are there for it). Up and down still scrolls the page: only a clearly sideways move
 * slides (swipeLock), and the tap that ends a swipe does not reach the row.
 */
export function SwipeDelete({ onDelete, label = "Delete", disabled = false, children }: { onDelete: () => void; label?: string; disabled?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const at = useRef<{ x: number; y: number; id: number; lock: "h" | "v" | null } | null>(null);
  const swiped = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const base = open ? -WIDTH : 0;

  // Open: a touch anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);

  const handlers = disabled ? {} : {
    onPointerDown: (e: RPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "touch") return;
      at.current = { x: e.clientX, y: e.clientY, id: e.pointerId, lock: null };
    },
    onPointerMove: (e: RPointerEvent<HTMLDivElement>) => {
      const s = at.current;
      if (!s || e.pointerId !== s.id) return;
      const x = e.clientX - s.x;
      if (!s.lock) { s.lock = swipeLock(x, e.clientY - s.y); if (s.lock === "h") e.currentTarget.setPointerCapture(e.pointerId); }
      if (s.lock !== "h") return;
      setDrag(Math.max(-WIDTH * 1.5, Math.min(0, base + x)));
    },
    onPointerUp: () => {
      const s = at.current;
      at.current = null;
      if (!s || s.lock !== "h") return;
      swiped.current = true;
      setOpen((drag ?? base) < -WIDTH / 2);
      setDrag(null);
    },
    onPointerCancel: () => { at.current = null; setDrag(null); },
    onClickCapture: (e: RMouseEvent) => {
      // The tap that ends a swipe, or one on the row while Delete shows (which closes it), does not reach the row.
      if (swiped.current || open) { swiped.current = false; e.preventDefault(); e.stopPropagation(); if (open) setOpen(false); }
    },
  };

  const x = drag ?? base;
  return (
    <div ref={box} className="swipe-del">
      {x < 0 && (
        <button type="button" className="swipe-del-btn" onClick={() => { setOpen(false); onDelete(); }} tabIndex={open ? 0 : -1}>
          {label}
        </button>
      )}
      <div className={`swipe-del-front ${drag === null ? "settle" : ""}`} style={x ? { transform: `translateX(${x}px)` } : undefined} {...handlers}>
        {children}
      </div>
    </div>
  );
}
