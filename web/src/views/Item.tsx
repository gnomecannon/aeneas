import { useEffect, useId, useState, type MouseEvent } from "react";
import type { Entity } from "@everythingapp/shared";
import { CaptureLocation, PLACE_NAME_MAX, osmUrl, placeIssue, placeName, spotAccuracy, spotWords } from "@everythingapp/shared";
import { useEntities, useEntity, useSyncState } from "../sync/hooks";
import { engine } from "../sync/engine";
import { softDelete } from "../sync/edits";
import { addPlace } from "../sync/actions";
import { useModules } from "../lib/modules";
import { isTauri, openExternal } from "../tauri/bridge";
import type { RelatedItem } from "../sync/api";
import { itemTitle } from "../components/LinkedItem";
import { kindLabel, linkFor } from "../lib/links";
import { fmtDateTime } from "../lib/time";
import { go } from "../lib/router";
import { plainError } from "../lib/errors";

/** Bookkeeping, links (shown under Related) and device state. */
const HIDDEN = new Set(["apple", "field_ts", "converted_to", "links", "suggested_tags", "suggested_kind", "sorted_by", "filing", "filing_attempts",
  "external_id", "fired", "snooze_log", "checkins", "attachments", "source", "processed", "thread"]);
/** A capture's place and spot, shown together as Where instead (Places). */
const CAPTURE_WHERE = new Set(["place", "location"]);

const rowStyle = { display: "flex", gap: 12, padding: "6px 0", borderBottom: "1px solid var(--line, rgba(127,127,127,.15))" } as const;

/**
 * Where a capture was made (CONTRACT.md, section 3, Places): the place, the spot with how close it is, Open in Maps
 * (OpenStreetMap, which gets the position only on that tap) and, for an exact spot, Save as a place. Nothing when the
 * capture has neither.
 */
function CaptureWhere({ fields }: { fields: Record<string, unknown> }) {
  const parsed = CaptureLocation.safeParse(fields.location);
  const loc = parsed.success ? parsed.data : null;
  // Kept on this device and not sorted yet, a capture has its place's id but not its name.
  const picked = useEntity(typeof fields.place_id === "string" ? fields.place_id : undefined);
  const name = typeof fields.place === "string" && fields.place.trim() ? fields.place.trim() : picked && !picked.deleted_at && picked.kind === "place" ? placeName(picked) : "";
  const { on } = useModules();
  if (!name && !loc) return null;
  const map = loc ? osmUrl(loc) : "";
  // The Windows and Android apps open web pages in the system browser.
  const openMap = (e: MouseEvent) => {
    if (!isTauri) return;
    e.preventDefault();
    void openExternal(map).catch(() => undefined);
  };
  const how = loc ? spotAccuracy(loc) : "";
  return (
    <div style={rowStyle}>
      <dt className="muted" style={{ minWidth: 120 }}>Where</dt>
      <dd className="col" style={{ margin: 0, gap: 4, overflowWrap: "anywhere" }}>
        {name && <div>{name}</div>}
        {loc && (
          <div>
            {spotWords(loc)}{how ? `, ${how}` : ""}{" "}
            <a className="small" href={map} target="_blank" rel="noopener noreferrer" onClick={openMap}>Open in Maps</a>
          </div>
        )}
        {/* An approximate area is kilometers across: as a place's own spot it would match captures it is not at. */}
        {loc && !loc.approximate && on("places") && <SaveAsPlace lat={loc.lat} lon={loc.lon} />}
      </dd>
    </div>
  );
}

/** Save as a place: a name, then a place with the capture's spot (and no address). */
function SaveAsPlace({ lat, lon }: { lat: number; lon: number }) {
  const id = useId();
  const places = useEntities("place");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState("");
  if (saved) return <div className="small ok" role="status">Saved as a place: {saved}. It is in <a href="#/settings/places">Places</a>.</div>;
  if (!open) return <div><button type="button" className="small" onClick={() => setOpen(true)}>Save as a place</button></div>;
  const save = async () => {
    const issue = placeIssue({ name });
    if (issue) return setErr(issue);
    setBusy(true);
    setErr("");
    try {
      const p = await addPlace({ name, lat, lon }, places);
      setSaved(placeName(p));
    } catch (e) {
      setErr(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="col" style={{ gap: 6 }} aria-label="Save as a place" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label htmlFor={`${id}-name`} style={{ margin: 0 }}>Name of the place</label>
      <div className="row">
        <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={PLACE_NAME_MAX} autoFocus style={{ width: "auto", flex: "1 1 160px", maxWidth: 260 }} />
        <button type="submit" className="small primary" disabled={busy || !name.trim()}>Save</button>
        <button type="button" className="small ghost" onClick={() => { setOpen(false); setErr(""); }}>Cancel</button>
      </div>
      {err && <div className="error" role="alert">{err}</div>}
    </form>
  );
}

function show(v: unknown): string {
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}T/.test(v) ? fmtDateTime(v) : v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" ? String((x as any).value ?? (x as any).text ?? (x as any).name ?? "") : show(x))).filter(Boolean).join(", ");
  return "";
}

/** "Related": what an item points at, what points at it, and people by name. Nothing when there is none. */
export function Related({ id, exclude = [] }: { id: string; exclude?: string[] }) {
  const [items, setItems] = useState<RelatedItem[]>([]);
  // Opened straight from a link, the page renders before the hub client exists: load once it does.
  const sync = useSyncState();
  const ready = !!engine.client && sync.status !== "setup";
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    engine.client?.related(id).then((r) => alive && setItems(r)).catch(() => alive && setItems([]));
    return () => { alive = false; };
  }, [id, ready]);
  const shown = items.filter((r) => !exclude.includes(r.why));
  if (!shown.length) return null;
  return (
    <section style={{ marginTop: 20 }}>
      <h2>Related</h2>
      <div className="list">
        {shown.map((r) => (
          <a key={r.id} className="item" href={linkFor(r.kind, r.id, r.title)}>
            <div className="body">
              <div className="t">{r.title}</div>
              {r.lines?.map((l) => <div key={l} className="small">{l}</div>)}
              <div className="meta"><span>{r.why}</span><span>{kindLabel(r.kind)}</span><span>{fmtDateTime(r.at)}</span></div>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}

/** Any item on its own page: what it says in plain words and what it connects to. */
export function Item({ id }: { id: string }) {
  const e = useEntity(id);
  const [fetched, setFetched] = useState<Entity | null>(null);
  useEffect(() => {
    if (e) return;
    engine.client?.entity(id).then((x) => setFetched(x as Entity)).catch(() => setFetched(null));
  }, [id, e]);
  const item = e ?? fetched;
  if (!item) return <div className="empty">Loading.</div>;
  if (item.deleted_at) return <div className="empty">This item was deleted.</div>;
  const title = itemTitle(item);
  // An all-day event is stored at midnight UTC: its day is the date part, not a local time.
  const allDay = item.kind === "event" && item.fields.all_day === true;
  const day = (v: unknown) => new Date(`${String(v).slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const isCapture = item.kind === "capture";
  const rows = Object.keys(item.fields).sort()
    .filter((k) => !HIDDEN.has(k) && !k.endsWith("_id") && !(allDay && (k === "end" || k === "all_day")) && !(isCapture && CAPTURE_WHERE.has(k)))
    .map((k) => [allDay && k === "start" ? "day" : k.replace(/_/g, " "), allDay && k === "start" ? day(item.fields[k]) : show(item.fields[k])] as const)
    .filter(([, v]) => v && v !== title);
  return (
    <div>
      <h1 style={{ overflowWrap: "anywhere" }}>{title}</h1>
      <div className="muted small">{kindLabel(item.kind)}, added {fmtDateTime(item.created_at)}</div>
      {(rows.length > 0 || isCapture) && (
        <dl className="fields" style={{ marginTop: 16 }}>
          {rows.map(([k, v]) => (
            <div key={k} style={rowStyle}>
              <dt className="muted" style={{ minWidth: 120, textTransform: "capitalize" }}>{k}</dt>
              <dd style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{v}</dd>
            </div>
          ))}
          {isCapture && <CaptureWhere fields={item.fields} />}
        </dl>
      )}
      <Related id={item.id} />
      <div className="actions" style={{ marginTop: 20 }}>
        {/* A capture the assistant filed: its chat is where a wrong filing is corrected. */}
        {item.kind === "capture" && typeof item.fields.thread === "string" && <button className="small" onClick={() => go(`/assistant/${String(item.fields.thread)}`)}>Fix the filing</button>}
        <button className="small ghost danger" onClick={() => { if (confirm("Delete this item?")) { void softDelete(item); history.back(); } }}>Delete</button>
      </div>
    </div>
  );
}
