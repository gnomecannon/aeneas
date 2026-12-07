import { useId, useState } from "react";
import type { Entity } from "@everythingapp/shared";
import { PLACE_ADDRESS_MAX, PLACE_NAME_MAX, placeIssue, placeName } from "@everythingapp/shared";
import { ModuleGate } from "../../components/ModuleGate";
import { placesSummary, sortedPlaces } from "../../lib/places";
import { useModules } from "../../lib/modules";
import { addPlace, editPlace } from "../../sync/actions";
import { softDelete } from "../../sync/edits";
import { useEntities } from "../../sync/hooks";
import { SubPage, errorText } from "./common";

/** The Settings menu row's line ("Home, Gym and 2 more", "None yet"), or null while Places is off. */
export function usePlacesSummary(): string | null {
  const { on } = useModules();
  const places = useEntities("place");
  return on("places") ? placesSummary(places) : null;
}

/**
 * Settings, Places (CONTRACT.md, section 3, Places): the places Capture's Location offers, each with its address and
 * "Picked at home" on the home one; Add, edit and Delete. A place is only what was typed, plus the spot of a capture
 * saved as a place. While Places is off the page offers to turn it on.
 */
export function PlacesPage() {
  return (
    <ModuleGate path="/settings/places">
      <SubPage path="/settings/places">
        <PlacesSettings />
      </SubPage>
    </ModuleGate>
  );
}

function PlacesSettings() {
  const places = useEntities("place");
  const live = sortedPlaces(places);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const addHome = async () => {
    setBusy(true);
    setErr("");
    try { await addPlace({ name: "Home", home: true }, places); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="small">Places you pick on Capture. Nothing is looked up: a place is the name and address you type.</div>
      {live.length === 0 && !adding ? (
        <div className="card col">
          <div>No places yet.</div>
          <div className="row">
            <button type="button" className="small primary" disabled={busy} onClick={() => void addHome()}>Add Home</button>
            <button type="button" className="small" onClick={() => setAdding(true)}>Add a place</button>
          </div>
          {err && <div className="error" role="alert">{err}</div>}
        </div>
      ) : (
        live.length > 0 && (
          <div className="list rows" aria-label="Places">
            {live.map((p) =>
              editing === p.id ? (
                <PlaceForm key={p.id} place={p} places={places} onDone={() => setEditing(null)} />
              ) : (
                <div key={p.id} className="item place-row">
                  <div className="body">
                    <div className="t">{placeName(p)}</div>
                    {(typeof p.fields.address === "string" && p.fields.address) || p.fields.home === true ? (
                      <div className="meta">
                        {typeof p.fields.address === "string" && p.fields.address && <span>{p.fields.address}</span>}
                        {p.fields.home === true && <span>Picked at home</span>}
                      </div>
                    ) : null}
                  </div>
                  <button type="button" className="small" onClick={() => { setAdding(false); setEditing(p.id); }} aria-label={`Edit ${placeName(p)}`}>Edit</button>
                </div>
              ),
            )}
          </div>
        )
      )}
      {adding ? (
        <PlaceForm places={places} onDone={() => setAdding(false)} />
      ) : (
        live.length > 0 && (
          <div className="row">
            <button type="button" className="small primary" onClick={() => { setEditing(null); setAdding(true); }}>Add</button>
          </div>
        )
      )}
    </>
  );
}

/** Add a place (no `place`) or edit one: name, address, picked at home, and Forget the spot on a place that has one. */
function PlaceForm({ place, places, onDone }: { place?: Entity; places: Entity[]; onDone: () => void }) {
  const id = useId();
  const f = place?.fields ?? {};
  const [name, setName] = useState(place ? placeName(place) : "");
  const [address, setAddress] = useState(typeof f.address === "string" ? f.address : "");
  const [home, setHome] = useState(f.home === true);
  const hasSpot = typeof f.lat === "number" && typeof f.lon === "number";
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    const issue = placeIssue({ name, address });
    if (issue) return setErr(issue);
    setBusy(true);
    setErr("");
    try {
      if (place) await editPlace(place, { name, address, home, forgetSpot: forget }, places);
      else await addPlace({ name, address, home }, places);
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!place || !confirm(`Delete ${placeName(place)}? Captures made there keep saying so.`)) return;
    setBusy(true);
    try {
      await softDelete(place);
      onDone();
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };

  return (
    <form className="card col place-form" aria-label={place ? `Edit ${placeName(place)}` : "Add a place"} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div>
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={PLACE_NAME_MAX} autoFocus />
      </div>
      <div>
        <label htmlFor={`${id}-address`}>Address (optional)</label>
        <input id={`${id}-address`} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={PLACE_ADDRESS_MAX} />
      </div>
      <label className="toggle-row">
        <input type="checkbox" checked={home} onChange={(e) => setHome(e.target.checked)} />
        Picked when this device is on your home network
      </label>
      {hasSpot && (
        <div className="row small">
          {forget ? (
            <>
              <span className="muted">The spot is forgotten when you save.</span>
              <button type="button" className="small ghost" onClick={() => setForget(false)}>Keep it</button>
            </>
          ) : (
            <>
              <span className="muted">Has its own spot, from a capture.</span>
              <button type="button" className="small" onClick={() => setForget(true)}>Forget the spot</button>
            </>
          )}
        </div>
      )}
      {err && <div className="error" role="alert">{err}</div>}
      <div className="row">
        <button type="submit" className="small primary" disabled={busy || !name.trim()}>Save</button>
        <button type="button" className="small ghost" onClick={onDone}>Cancel</button>
        {place && <button type="button" className="small ghost danger" disabled={busy} onClick={() => void remove()}>Delete</button>}
      </div>
    </form>
  );
}
