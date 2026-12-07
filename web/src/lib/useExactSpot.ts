import { useEffect, useRef, useState } from "react";
import { SPOT_WAIT_MS, type CaptureLocation } from "@everythingapp/shared";
import { SPOT_NOT_FOUND, SPOT_NO_API, keepSpotNoticeSeen, spotFromPosition, spotNoticeSeen, spotReason } from "./places";

/** Use Phone Location on Capture: off, asking the device, the spot it found, or why there is none. */
export type SpotState = { kind: "off" } | { kind: "finding" } | { kind: "found"; loc: CaptureLocation } | { kind: "none"; reason: string };

/** What Save gets: the spot, or why there is none. */
export type SpotResult = { loc: CaptureLocation } | { reason: string };

/**
 * Capture's Use Phone Location switch (CONTRACT.md, section 3, Places). Turned on, it asks the device once for its precise
 * position (`getCurrentPosition` with high accuracy; nothing watches or tracks), after saying once on this device whose
 * location service may find it (privacy rule 16). Off when Capture opens; the screen turns it off after every save.
 */
export function useExactSpot() {
  const [state, setState] = useState<SpotState>({ kind: "off" });
  // The state as Save reads it after waiting, not as it was when Save was pressed.
  const latest = useRef<SpotState>(state);
  const [asking, setAsking] = useState(false);
  // Each request has its number: an answer that comes after the switch was turned off, or on again, is dropped.
  const gen = useRef(0);
  const pending = useRef<Promise<SpotResult> | null>(null);
  const set = (s: SpotState) => {
    latest.current = s;
    setState(s);
  };
  useEffect(() => () => void gen.current++, []);

  const find = () => {
    const my = ++gen.current;
    // A page that is not https (a hub opened by its plain http address) gets no position from any browser.
    const geo = typeof navigator !== "undefined" && "geolocation" in navigator && globalThis.isSecureContext !== false ? navigator.geolocation : null;
    if (!geo) {
      pending.current = null;
      set({ kind: "none", reason: SPOT_NO_API });
      return;
    }
    set({ kind: "finding" });
    pending.current = new Promise<SpotResult>((resolve) => {
      const done = (s: { kind: "found"; loc: CaptureLocation } | { kind: "none"; reason: string }) => {
        if (gen.current === my) set(s);
        resolve(s.kind === "found" ? { loc: s.loc } : { reason: s.reason });
      };
      try {
        geo.getCurrentPosition(
          (pos) => {
            const loc = spotFromPosition(pos);
            done(loc ? { kind: "found", loc } : { kind: "none", reason: SPOT_NOT_FOUND });
          },
          (e) => done({ kind: "none", reason: spotReason(e.code) }),
          // A fresh position, not one the browser kept from before: the spot is where this capture is made.
          { enableHighAccuracy: true, maximumAge: 0, timeout: 60_000 },
        );
      } catch {
        done({ kind: "none", reason: SPOT_NO_API });
      }
    });
  };

  const turnOn = () => {
    if (spotNoticeSeen()) find();
    else setAsking(true);
  };
  /** Use my location, under the notice: said once on this device, then the position is asked for. */
  const agree = () => {
    keepSpotNoticeSeen();
    setAsking(false);
    find();
  };
  const notNow = () => setAsking(false);
  const turnOff = () => {
    gen.current++;
    pending.current = null;
    setAsking(false);
    set({ kind: "off" });
  };

  /**
   * For Save: the spot, or why there is none, waiting up to `waitMs` for one still on its way; null while the switch
   * is off.
   */
  const settle = async (waitMs = SPOT_WAIT_MS): Promise<SpotResult | null> => {
    const s = latest.current;
    if (s.kind === "off") return null;
    if (s.kind === "found") return { loc: s.loc };
    if (s.kind === "none") return { reason: s.reason };
    const p = pending.current;
    if (!p) return { reason: SPOT_NOT_FOUND };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<SpotResult>((r) => (timer = setTimeout(() => r({ reason: SPOT_NOT_FOUND }), waitMs)));
    try {
      return await Promise.race([p, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  return { state, on: state.kind !== "off", asking, turnOn, agree, notNow, turnOff, settle };
}

export type ExactSpot = ReturnType<typeof useExactSpot>;
