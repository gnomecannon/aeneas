import type { CaptureLocation, Entity, Source } from "@everythingapp/shared";
import { classifyCapture } from "@everythingapp/shared";
import { captureWhere, otherHomes } from "../lib/places";
import { engine } from "./engine";
import { createEntity, updateEntity, now, uuid } from "./edits";
import { HubError } from "./api";
import { completeTaskPatch } from "@everythingapp/shared";
import { isWindowsApp } from "../tauri/bridge";
import { celebrate } from "../feel/events";

export const SOURCE: Source = isWindowsApp ? "windows" : "web";

function isNetworkError(e: unknown): boolean {
  return !(e instanceof HubError);
}

export interface CaptureResult {
  capture: Entity;
  created: Entity[];
  suggested_kind?: string;
  offline: boolean;
}

/** Fields for a converted entity derived from a capture text, matching the hub defaults. */
export function conversionFields(kind: string, text: string): Record<string, unknown> {
  const t = text.trim();
  const first = t.split("\n")[0].slice(0, 120);
  switch (kind) {
    case "task":
      // To do at its end (a time-based order is after the small ones drags give); it went to the Inbox before 2026-12-03.
      return { title: first, notes: t.includes("\n") ? t : undefined, status: "next", order: Date.now() };
    case "note":
      return { title: first.slice(0, 80), body: t, tags: [], path: `Inbox/${first.slice(0, 60).replace(/[\\/:*?"<>|]/g, "-")}.md` };
    case "reminder":
      // A reminder is a task with a reminder time.
      return { title: first, status: "scheduled", order: Date.now(), remind_at: new Date(Date.now() + 3600_000).toISOString(), friction: "none" };
    case "log":
      return { type: "custom", value: t, at: now(), source: SOURCE };
    case "fact":
      return { category: "preference", key: t.toLowerCase().slice(0, 40).replace(/\W+/g, "_"), value: t, source: "user" };
    default:
      return {};
  }
}

function stripUndefined(f: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
}

/**
 * How long Save waits for the hub before it keeps the capture here instead. The client's own limit is 3 minutes: on a
 * hung connection Save stayed grey that long, and the text was lost if Android closed the app meanwhile.
 */
export const CAPTURE_HUB_WAIT_MS = 8_000;

/** Where a capture was made (Places): the place picked on Capture, and the spot found for it while Use Phone Location was on. */
export interface CaptureWhereInput {
  placeId?: string | null;
  location?: CaptureLocation | null;
}

/**
 * Save and sort a capture. Out of reach of the hub it is kept here with `sort: true`, and the hub sorts it (diary, then
 * the assistant files it) once it syncs, so nothing saved offline waits in Unsorted Info.
 */
export async function capture(text: string, source: Source = SOURCE, waitMs = CAPTURE_HUB_WAIT_MS, where: CaptureWhereInput = {}): Promise<CaptureResult> {
  // One id for the capture whichever way it goes: a reply lost after the hub saved it left a second copy here, which
  // the hub then filed a second time.
  const id = uuid();
  // The place and the spot go with it both ways, as the same fields; a work capture keeps neither.
  const place = captureWhere(text, where);
  // Sync already found the hub out of reach: kept here at once, without waiting on a request that cannot answer.
  if (engine.client && engine.state.status !== "offline") {
    // A hub that has not answered by then is treated as out of reach, exactly as a network error.
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), waitMs);
    try {
      const res = await engine.client.capture(text, source, true, id, wait.signal, place);
      const all = [res.capture, ...(res.created ?? [])];
      await engine.absorb(all);
      return { capture: res.capture, created: res.created ?? [], suggested_kind: res.suggested_kind, offline: false };
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  const cls = classifyCapture(text);
  // Kept as the capture's own `place_id` and `location`: the hub names the place and writes the diary line with it
  // when it sorts the capture on arrival.
  const cap = await createEntity("capture", { text, source, processed: false, sort: true, suggested_kind: cls.kind, ...place }, "personal", id);
  return { capture: cap, created: [], suggested_kind: cls.kind, offline: true };
}

/** A place's name as it is kept: one line, its spaces as typed but never doubled, trimmed (as the hub keeps it). */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * A new saved place (Places): what the person typed, and a spot only from a capture saved as a place. One picked at
 * home takes `home` off the others in the same change, so no screen shows two (the hub does the same).
 */
export async function addPlace(input: { name: string; address?: string; home?: boolean; lat?: number; lon?: number }, others: Entity[]): Promise<Entity> {
  const address = (input.address ?? "").trim();
  const spot = typeof input.lat === "number" && typeof input.lon === "number" ? { lat: input.lat, lon: input.lon } : {};
  const place = await createEntity("place", { name: oneLine(input.name), ...(address ? { address } : {}), ...(input.home ? { home: true } : {}), ...spot });
  if (input.home) for (const o of otherHomes(others, place.id)) await updateEntity(o, { home: false });
  return place;
}

/**
 * A saved place as edited in Settings. Only what changed is written, so an edit made meanwhile on another device to
 * another field stays; an emptied address and a forgotten spot are cleared (null).
 */
export async function editPlace(place: Entity, input: { name: string; address: string; home: boolean; forgetSpot?: boolean }, others: Entity[]): Promise<Entity> {
  const f = place.fields;
  const fields: Record<string, unknown> = {};
  const name = oneLine(input.name);
  if (name !== f.name) fields.name = name;
  const address = input.address.trim();
  if (address !== (typeof f.address === "string" ? f.address : "")) fields.address = address || null;
  if (input.home !== (f.home === true)) fields.home = input.home;
  if (input.forgetSpot && (f.lat != null || f.lon != null)) Object.assign(fields, { lat: null, lon: null });
  if (input.home) for (const o of otherHomes(others, place.id)) await updateEntity(o, { home: false });
  return Object.keys(fields).length ? updateEntity(place, fields) : place;
}

export async function convertCapture(cap: Entity, kind: "task" | "note" | "reminder" | "log" | "fact"): Promise<Entity> {
  const text = String(cap.fields.text ?? "");
  if (engine.client) {
    try {
      const ent = await engine.client.convert(cap.id, kind);
      await engine.absorb([ent]);
      await engine.refetch(cap.id);
      return ent;
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  const ent = await createEntity(kind === "reminder" ? "task" : kind, stripUndefined(conversionFields(kind, text)));
  await updateEntity(cap, { processed: true, converted_to: [...((cap.fields.converted_to as string[]) ?? []), ent.id] });
  return ent;
}

export async function discardCapture(cap: Entity): Promise<void> {
  await updateEntity(cap, { processed: true });
}

export async function snoozeReminder(r: Entity, until: string, reason?: string): Promise<void> {
  const f = r.fields as { friction: string; snooze_log?: Array<{ at: string; until: string; reason: string }> };
  if (engine.client) {
    try {
      await engine.client.snooze(r.id, until, reason);
      await engine.refetch(r.id);
      return;
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  if (f.friction !== "none" && !reason?.trim()) throw new HubError(422, "reason required to snooze this reminder");
  await updateEntity(r, {
    snoozed_until: until,
    snooze_log: [...(f.snooze_log ?? []), { at: now(), until, reason: reason ?? "" }],
  });
}

/**
 * Snoozes a reminder for `minutes` from now. A reminder that asks why (friction "reason") asks first; backing out of
 * that question snoozes nothing and returns false.
 */
export async function snoozeFor(r: Entity, minutes: number): Promise<boolean> {
  let reason: string | undefined;
  if (String(r.fields.friction ?? "none") !== "none") {
    const said = window.prompt("Reason to snooze");
    if (said === null) return false;
    reason = said;
  }
  await snoozeReminder(r, new Date(Date.now() + minutes * 60_000).toISOString(), reason);
  return true;
}

/**
 * Done on a task, the same from every screen (Now, Tasks, the Windows widget): a repeating task moves its reminder and
 * deadline on to the next time instead of finishing.
 */
export function completeTask(t: Entity): Promise<Entity> {
  return updateEntity(t, completeTaskPatch(t.fields));
}

export async function ackReminder(r: Entity): Promise<void> {
  if (engine.client) {
    try {
      await engine.client.ack(r.id);
      celebrate("complete");
      await engine.refetch(r.id);
      return;
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  await updateEntity(r, completeTaskPatch(r.fields));
  celebrate("complete");
}
