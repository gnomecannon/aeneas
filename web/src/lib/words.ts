import { useEffect, useState } from "react";
import type { Entity } from "@everythingapp/shared";
import { engine } from "../sync/engine";
import { useHubReady } from "../sync/hooks";

/**
 * Word of the day (module `words`; CONTRACT.md, section 3, Word of the day). The hub's local model picks one vocabulary
 * word a day from the kinds of words the owner chose, and keeps it as a `word` item that syncs to every device. Today
 * shows it, and Settings, Word of the day edits the kinds. Showing Today never asks the model: only Choose today's word
 * does (`POST /words/today`).
 */

/** What the hub uses when no kinds are saved. */
export const DEFAULT_WORD_KINDS = "any good vocabulary word";

/** The words on Today's card and on Settings, Word of the day. */
export const WORDS_TEXT = {
  title: "Word of the day",
  choose: "Choose today's word",
  choosing: "Choosing today's word...",
  noWord: "No word was chosen. Try again in a moment.",
  kinds: "Kinds of words",
  hint: "Separate kinds with commas, for example: legal terms, music theory, words from Latin. Each day takes the next kind in turn.",
  save: "Save",
  saved: "Saved.",
} as const;

/**
 * The kinds of words in the owner's text: split at commas, semicolons and line breaks, spaces trimmed, empty ones
 * dropped, each named once (case ignored). None means the default.
 */
export function wordKinds(text: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (text ?? "").split(/[,;\r\n]/)) {
    const k = part.replace(/\s+/g, " ").trim();
    if (!k || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out.length ? out : [DEFAULT_WORD_KINDS];
}

/** Whether a word was picked for one of the kinds (case ignored); with the kinds not known yet, any word is. */
export function inKinds(word: Entity, kinds: readonly string[] | null): boolean {
  if (!kinds) return true;
  const category = String(word.fields.category ?? "").toLowerCase();
  return kinds.some((k) => k.toLowerCase() === category);
}

/**
 * Today's word among the synced `word` items: the newest one for `date` whose category is one of the owner's kinds
 * now, so a word picked before the kinds changed is not today's any more. Null when there is none.
 */
export function todayWord(words: readonly Entity[], date: string, kinds: readonly string[] | null): Entity | null {
  let best: Entity | null = null;
  for (const w of words) {
    if (w.kind !== "word" || w.deleted_at || w.fields.date !== date || !inKinds(w, kinds)) continue;
    if (!best || w.created_at > best.created_at) best = w;
  }
  return best;
}

/** A word's fields as the card shows them; empty strings for what it does not have. */
export interface WordParts { word: string; line: string; meaning: string; example: string; origin: string }

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The word, its part of speech and respelling on one line ("noun · PET-ri-kor"), the meaning, the example, the origin. */
export function wordParts(e: Entity): WordParts {
  const f = e.fields;
  return {
    word: text(f.word),
    line: [text(f.part_of_speech), text(f.pronunciation)].filter(Boolean).join(" · "),
    meaning: text(f.definition),
    example: text(f.example),
    origin: text(f.origin),
  };
}

// ---------- The kinds of words, kept for the next visit ----------

/** Where this device keeps the kinds last heard from the hub, so Today can tell today's word at once. */
const KINDS_KEY = "ea.words.kinds";

let cachedKinds: string | null = (() => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(KINDS_KEY);
  } catch {
    return null;
  }
})();
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

function keepKinds(kinds: string): void {
  cachedKinds = kinds;
  try { localStorage.setItem(KINDS_KEY, kinds); } catch { /* private window */ }
  listeners.forEach((f) => f());
}

/** Ask the hub for the kinds of words again (GET /words/settings). */
export function refreshWordKinds(): Promise<void> {
  const c = engine.client;
  if (!c) return Promise.resolve();
  loading ??= c.wordSettings().then((r) => keepKinds(r.kinds || r.default || DEFAULT_WORD_KINDS)).catch(() => undefined).finally(() => { loading = null; });
  return loading;
}

/** Save the kinds of words for every device; the hub's answer becomes the text kept. A refusal throws the hub's sentence. */
export async function saveWordKinds(kinds: string): Promise<string> {
  const c = engine.client;
  if (!c) throw new Error("Not connected to a hub");
  const r = await c.setWordSettings(kinds);
  const saved = r.kinds || r.default || DEFAULT_WORD_KINDS;
  keepKinds(saved);
  return saved;
}

/**
 * The owner's kinds of words as typed (null until the hub has answered once on this device), asked again each time a
 * screen that uses them opens while `on`. Rerenders when they change, here or after a save.
 */
export function useWordKinds(on: boolean): string | null {
  const [, bump] = useState(0);
  const ready = useHubReady();
  useEffect(() => {
    const f = () => bump((x) => x + 1);
    listeners.add(f);
    if (on && ready) void refreshWordKinds();
    return () => { listeners.delete(f); };
  }, [on, ready]);
  return cachedKinds;
}
