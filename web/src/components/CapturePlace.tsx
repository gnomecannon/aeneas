import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { PLACE_ADDRESS_MAX, PLACE_NAME_MAX, placeGuess, placeIssue, placeName } from "@everythingapp/shared";
import { plainError } from "../lib/errors";
import { LOCATION, NO_LOCATION, lastPlaceChoice, onHomeNetwork, sortedPlaces, spotFound, spotNoticeSeen, spotSwitchLabel, SPOT_FINDING } from "../lib/places";
import { spotNotice } from "../lib/mealsTax";
import { useExactSpot } from "../lib/useExactSpot";
import { addPlace } from "../sync/actions";
import { META } from "../sync/db";
import { useEntities, useMeta, useSyncState } from "../sync/hooks";
import { isAndroid, isTauri, isWindowsApp, showMainWindow } from "../tauri/bridge";

/**
 * Where a capture is made (CONTRACT.md, section 3, Places), on Capture and the small capture window while the Places
 * module is on: Location beside the voice buttons, opening to the places and the Use Phone Location switch, and under
 * the row the notice said once before the first spot, the switch's line and the small Add a place form.
 */
export function useCapturePlace() {
  const places = useEntities("place");
  const live = useMemo(() => sortedPlaces(places), [places]);
  const sync = useSyncState();
  const hubUrl = useMeta<string>(META.hubUrl) ?? "";
  const onHome = onHomeNetwork({ app: isTauri, route: sync.route, hubUrl });
  // When Location last guessed: as Capture opens, after each save, and whenever the window comes back to the front
  // (the small capture window is hidden and shown again, never opened afresh).
  const [guessedAt, setGuessedAt] = useState(() => new Date());
  useEffect(() => {
    const again = () => setGuessedAt(new Date());
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  const guess = useMemo(() => placeGuess({ places, last: lastPlaceChoice(), onHome, now: guessedAt }), [places, onHome, guessedAt]);
  // A place picked under Location, or None (null), until the next save; until then Location shows the guess.
  const [picked, setPicked] = useState<{ id: string | null } | null>(null);
  const want = picked ? picked.id : guess;
  // Location always shows what will be saved: a place deleted meanwhile is None.
  const chosen = want && live.some((p) => p.id === want) ? want : null;
  const spot = useExactSpot();
  const [adding, setAdding] = useState(false);
  /** As Capture opens: Location guesses afresh and the switch is off. After every save, and as the small window hides. */
  const reset = () => {
    setPicked(null);
    setAdding(false);
    spot.turnOff();
    setGuessedAt(new Date());
  };
  return { places, live, chosen, pick: (id: string | null) => setPicked({ id }), spot, adding, setAdding, reset };
}

export type CapturePlace = ReturnType<typeof useCapturePlace>;

function PinIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" style={{ flex: "none" }}>
      <path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" />
    </svg>
  );
}

/** The filled arrow beside Location's place while the switch is on. */
function ArrowIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" style={{ flex: "none" }}>
      <path d="M21 3 3 10.5l7.6 2.9L13.5 21Z" />
    </svg>
  );
}

/** The switch's name on this device: "Use Phone Location", "Use Computer Location" and so on. */
export const switchLabel = () => spotSwitchLabel({ android: isAndroid, windows: isWindowsApp, ua: typeof navigator === "undefined" ? "" : navigator.userAgent });

/**
 * Location, in Capture's row of small buttons: what the capture goes with ("Location Home"), opening to a small panel
 * with the saved places, None, Add a place, Edit places and the Use Phone Location switch. Picking a place keeps it open
 * (the switch is in it too); a click outside, or Escape, closes it. `mini`: the small capture window, where it opens upward.
 */
export function PlaceControls({ cp, mini = false }: { cp: CapturePlace; mini?: boolean }) {
  const ref = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    const close = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ref.current?.open) return;
      ref.current.open = false;
      ref.current.querySelector("summary")?.focus();
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", esc);
    };
  }, []);
  const close = () => { if (ref.current) ref.current.open = false; };
  // The panel is as tall as the room it opens into (above Location in the small window, below it elsewhere), and
  // scrolls past that, so none of it is drawn outside the window.
  const pop = useRef<HTMLDivElement | null>(null);
  const fit = () => {
    const d = ref.current;
    if (!d?.open || !pop.current) return;
    const r = d.getBoundingClientRect();
    const room = mini ? r.top - 12 : window.innerHeight - r.bottom - 12;
    pop.current.style.maxHeight = `${Math.max(160, Math.min(420, room))}px`;
  };
  const current = cp.live.find((p) => p.id === cp.chosen);
  const name = current ? placeName(current) : NO_LOCATION;
  const label = switchLabel();
  // The small capture window stays on top of the main one: Settings opens in the main window instead.
  const editPlaces = (e: MouseEvent) => {
    close();
    if (mini && isTauri) {
      e.preventDefault();
      void showMainWindow("/settings/places");
    }
  };
  // Turned on for the first time on this device, the switch first says whose service finds the spot, under the row:
  // the panel closes so that is not hidden behind it.
  const turn = (on: boolean) => {
    if (!on) return cp.spot.turnOff();
    if (!spotNoticeSeen()) close();
    cp.spot.turnOn();
  };
  const choice = (id: string | null, title: string) => (
    <button key={id ?? "none"} type="button" role="radio" aria-checked={cp.chosen === id} aria-label={title} className="small ghost place-choice" onClick={() => cp.pick(id)}>
      <span className="place-name">{title}</span>
      <span className="place-check" aria-hidden="true">{cp.chosen === id ? "✓" : ""}</span>
    </button>
  );
  const switchOn = cp.spot.on || cp.spot.asking;
  return (
    <details ref={ref} className={`dropdown place-chip${mini ? " up" : ""}`} onToggle={fit}>
      <summary className="small" title="Where this capture is from" aria-label={`${LOCATION}: ${name}${switchOn ? `, ${label} on` : ""}`}>
        <PinIcon />
        <span>{LOCATION}</span>
        <span className="place-name muted">{name}</span>
        {switchOn && <span className="place-arrow"><ArrowIcon /></span>}
      </summary>
      <div ref={pop} className="dropdown-pop place-panel">
        <div role="radiogroup" aria-label={LOCATION} className="col">
          {cp.live.map((p) => choice(p.id, placeName(p)))}
          {choice(null, NO_LOCATION)}
        </div>
        <div className="row place-links">
          <button type="button" className="small ghost" onClick={() => { cp.setAdding(true); close(); }}>Add a place</button>
          <a href="#/settings/places" onClick={editPlaces}>Edit places</a>
        </div>
        <hr />
        <label className="toggle-row small-toggle place-switch">
          <span>{label}</span>
          <input type="checkbox" role="switch" className="switch" aria-label={label} checked={switchOn} onChange={(e) => turn(e.target.checked)} />
        </label>
      </div>
    </details>
  );
}

/** Under the row: whose service finds the spot (once), what the switch found, and the Add a place form. */
export function PlaceNotes({ cp, work }: { cp: CapturePlace; work: boolean }) {
  const s = cp.spot.state;
  return (
    <>
      {cp.spot.asking && (
        <div className="card col small capture-where" role="alertdialog" aria-label="Before using your location">
          <span>{spotNotice(isWindowsApp ? "windows" : isAndroid ? "android" : null, navigator.userAgent)}</span>
          <div className="row">
            <button type="button" className="small primary" onClick={cp.spot.agree}>Use my location</button>
            <button type="button" className="small ghost" onClick={cp.spot.notNow}>Not now</button>
          </div>
        </div>
      )}
      {s.kind !== "off" && (
        <div className="muted small capture-where" role="status">
          {s.kind === "finding" ? <><span className="spinner" aria-hidden="true" /> {SPOT_FINDING}</> : s.kind === "found" ? spotFound(s.loc) : s.reason}
        </div>
      )}
      {work && (cp.chosen || cp.spot.on) && <div className="muted small capture-where">A work capture keeps no place and no spot.</div>}
      {cp.adding && <AddPlaceForm cp={cp} />}
    </>
  );
}

/** Add a place, from Location's panel: a name, an address if wanted, and whether it is picked at home. */
function AddPlaceForm({ cp }: { cp: CapturePlace }) {
  const id = useId();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [home, setHome] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    const issue = placeIssue({ name, address });
    if (issue) return setErr(issue);
    setBusy(true);
    setErr("");
    try {
      const p = await addPlace({ name, address, home }, cp.places);
      cp.pick(p.id);
      cp.setAdding(false);
    } catch (e) {
      setErr(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card col small capture-where" aria-label="Add a place" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div>
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={PLACE_NAME_MAX} autoFocus placeholder="Gym" />
      </div>
      <div>
        <label htmlFor={`${id}-address`}>Address (optional)</label>
        <input id={`${id}-address`} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={PLACE_ADDRESS_MAX} />
      </div>
      <label className="toggle-row small-toggle">
        <input type="checkbox" checked={home} onChange={(e) => setHome(e.target.checked)} />
        Picked when this device is on your home network
      </label>
      {err && <div className="error" role="alert">{err}</div>}
      <div className="row">
        <button type="submit" className="small primary" disabled={busy || !name.trim()}>Add</button>
        <button type="button" className="small ghost" onClick={() => cp.setAdding(false)}>Cancel</button>
      </div>
    </form>
  );
}
