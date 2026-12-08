import fs from "node:fs";
import path from "node:path";
import type { Entity } from "@everythingapp/shared";
import type { Hub } from "./hub.js";
import { withPriority } from "./ai/backends.js";
import { dayKey } from "./metrics.js";
import { scheduleDaily } from "./schedule.js";
import { StoreError, type Store } from "./store.js";
import { errCode } from "./logsafe.js";

/**
 * Word of the day (module `words`; CONTRACT.md, Word of the day). Once a day the local model picks one vocabulary word
 * from the kinds of words the owner chose (Settings, Word of the day), and the hub keeps it as a `word` item that syncs
 * to every device, where Today shows it and the widgets do. The kinds take turns, one a day. Nothing personal goes into
 * the ask, but it runs on the local model only, like every other background job: the kinds say what the owner is into.
 */

export const DEFAULT_WORD_KINDS = "any good vocabulary word";
/** The setting as typed: at most this many characters. */
export const WORD_KINDS_MAX = 300;
/** At most this many kinds, each at most WORD_KIND_MAX characters. */
export const WORD_KINDS_COUNT = 12;
export const WORD_KIND_MAX = 60;
/** How many earlier words the ask names, so the model does not pick them again (every earlier word is refused anyway). */
const RECENT_NAMED = 60;
/** Tries before giving up for now: a repeat or an answer that breaks a rule is asked again. */
const TRIES = 3;

export interface WordSettings { kinds: string }

/** The kinds of words, one per entry: split at commas, semicolons and line breaks; none is the default. */
export function wordKindsList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const k = part.replace(/\s+/g, " ").trim();
    if (!k || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out.length ? out : [DEFAULT_WORD_KINDS];
}

/** The setting from a request body, or a sentence saying what is wrong with it. Empty means the default. */
export function readWordSettings(raw: unknown): WordSettings | { problem: string } {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (typeof body.kinds !== "string") return { problem: "Say which kinds of words you want, or leave it empty for any good vocabulary word." };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0009\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/.test(body.kinds)) return { problem: "The kinds of words have a character that cannot be typed. Type them again." };
  const kinds = body.kinds.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join(", ");
  if (kinds.length > WORD_KINDS_MAX) return { problem: `That is too long: keep the kinds of words to ${WORD_KINDS_MAX} characters.` };
  const list = wordKindsList(kinds);
  if (list.length > WORD_KINDS_COUNT) return { problem: `That is more than ${WORD_KINDS_COUNT} kinds of words. Leave some out.` };
  const long = list.find((k) => k.length > WORD_KIND_MAX);
  if (long) return { problem: `"${long.slice(0, 40)}..." is too long for one kind of word: keep each to ${WORD_KIND_MAX} characters, and separate them with commas.` };
  return { kinds: kinds || DEFAULT_WORD_KINDS };
}

function settingsFile(hub: Hub): string { return path.join(hub.cfg.dataDir, "words.json"); }

/** The owner's kinds of words, the default when none were saved or the file cannot be read. */
export function wordSettings(hub: Hub): WordSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(hub), "utf8")) as unknown;
    const read = readWordSettings(raw);
    if ("kinds" in read) return read;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`[words] settings not read: ${errCode(e)}`);
  }
  return { kinds: DEFAULT_WORD_KINDS };
}

/** PUT /words/settings: written to a temp file and renamed over the old one, so a failed write never leaves half a file. */
export function saveWordSettings(hub: Hub, raw: unknown): WordSettings {
  const read = readWordSettings(raw);
  if ("problem" in read) throw new StoreError(400, read.problem);
  const file = settingsFile(hub);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(read), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return read;
}

/** Days since 1970-01-01 for a `YYYY-MM-DD` day: the kinds take turns by it, so each day has its own. */
function dayNumber(date: string): number {
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 86_400_000) : 0;
}

/** The kind of word for a day: the kinds take turns, one a day, in the order they were typed. */
export function kindForDay(kinds: string[], date: string): string {
  if (!kinds.length) return DEFAULT_WORD_KINDS;
  return kinds[((dayNumber(date) % kinds.length) + kinds.length) % kinds.length];
}

/** Every word the hub has made, newest first. */
export function allWords(store: Store): Entity[] {
  return store.list({ kind: "word", limit: 100000 })
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/**
 * The word for a day: the newest one made for it from a kind of word the owner still has. A word made before they
 * changed their kinds is not the day's word any more, so the next ask makes one from the new kinds.
 */
export function wordFor(store: Store, date: string, kinds: string[]): Entity | null {
  const wanted = new Set(kinds.map((k) => k.toLowerCase()));
  return allWords(store).find((w) => w.fields.date === date && wanted.has(String(w.fields.category ?? "").toLowerCase())) ?? null;
}

/** GET /words/today. */
export function wordToday(hub: Hub, now: Date = new Date()): Entity | null {
  return wordFor(hub.store, dayKey(now), wordKindsList(wordSettings(hub).kinds));
}

export const WORD_SYSTEM = [
  "You pick one English vocabulary word for a word of the day card. Reply with strict JSON only, no prose, no code fence.",
  'Shape: {"word": string, "part_of_speech": string, "pronunciation": string, "definition": string, "example": string, "origin": string}.',
  "Pick a real word that standard English dictionaries list, one a curious adult may not know yet but can use. No proper nouns, nothing vulgar or hateful.",
  "word: the word in its dictionary form, lowercase unless it is always written with a capital.",
  "part_of_speech: noun, verb, adjective, adverb or the like, in lowercase.",
  "pronunciation: a plain respelling, syllables joined by hyphens, the stressed one in capitals, like ser-uhn-DIP-i-tee.",
  "definition: its most common meaning in one plain sentence of at most 30 words, without using the word itself.",
  "example: one natural sentence of at most 25 words that uses the word.",
  "origin: where the word comes from in one short sentence, or an empty string when you are not sure.",
  "No dashes as punctuation, no emoji.",
].join(" ");

/** Letters a good word may start with, for variety: the ask welcomes one, it does not demand it. */
const LETTERS = "abcdefghilmnoprstuvw";

/** What the model is asked, for one kind of word, naming the words used before. */
export function wordAsk(kind: string, used: string[], letter: string): string {
  return [
    `Kind of word: ${kind}.`,
    `For variety, a word starting with "${letter}" is welcome if a good one fits that kind.`,
    used.length ? `Do not pick any of these, used before: ${used.join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}

/** Em and en dashes as punctuation become commas: the style every screen keeps. */
function plain(s: string): string {
  return s.replace(/\s*[–—]\s*/g, ", ").replace(/\s+/g, " ").trim();
}

function text(v: unknown, max: number): string {
  return typeof v === "string" ? plain(v).slice(0, max).trim() : "";
}

export interface WordFields {
  word: string;
  part_of_speech?: string;
  pronunciation?: string;
  definition: string;
  example?: string;
  origin?: string;
}

/** The model's answer without trusting it: null when it has no usable word or meaning. */
export function parseModelWord(raw: string): WordFields | null {
  let obj: Record<string, unknown>;
  try {
    const cleaned = raw.replace(/```(?:json)?/g, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const word = text(obj.word, 60);
  // A word or a short phrase of letters ("non sequitur", "laissez-faire", "o'clock"), never a sentence.
  if (word.length < 2 || word.length > 40 || !/^\p{L}[\p{L}' -]*\p{L}$/u.test(word) || word.split(" ").length > 3) return null;
  const definition = text(obj.definition, 400);
  if (definition.length < 8) return null;
  const out: WordFields = { word, definition };
  const pos = text(obj.part_of_speech, 30).toLowerCase();
  if (pos && /^[\p{L} ]+$/u.test(pos)) out.part_of_speech = pos;
  const said = text(obj.pronunciation, 80).replace(/^\/|\/$/g, "").trim();
  if (said) out.pronunciation = said;
  // An example that does not use the word (or the start of it, for "running" from "run") is no example.
  const example = text(obj.example, 300);
  const stem = word.toLowerCase().slice(0, Math.min(word.length, 5));
  if (example && example.toLowerCase().includes(stem)) out.example = example;
  const origin = text(obj.origin, 300);
  if (origin) out.origin = origin;
  return out;
}

export interface WordResult { word: Entity | null; problem?: string }

/** Builds under way, per hub and day: two devices opening Today at once wait for one word. */
const building = new WeakMap<Hub, Map<string, Promise<WordResult>>>();

/**
 * POST /words/today: today's word, made now if there is none yet (or only one from kinds the owner since changed).
 * It waits for the model; a second ask while one is under way waits for the same word.
 */
export function buildWord(hub: Hub, now: Date = new Date(), pick: () => string = () => LETTERS[Math.floor(Math.random() * LETTERS.length)]): Promise<WordResult> {
  const date = dayKey(now);
  const mine = building.get(hub) ?? new Map<string, Promise<WordResult>>();
  building.set(hub, mine);
  const running = mine.get(date);
  if (running) return running;
  const p = makeWord(hub, date, pick).finally(() => mine.delete(date));
  mine.set(date, p);
  return p;
}

async function makeWord(hub: Hub, date: string, pick: () => string): Promise<WordResult> {
  const kinds = wordKindsList(wordSettings(hub).kinds);
  const existing = wordFor(hub.store, date, kinds);
  if (existing) return { word: existing };
  if (!hub.ai.available()) return { word: null, problem: "The hub has no model set up yet, so it cannot choose a word." };
  const kind = kindForDay(kinds, date);
  const earlier = allWords(hub.store).map((w) => String(w.fields.word ?? "")).filter(Boolean);
  const used = new Set(earlier.map((w) => w.toLowerCase()));
  const named = earlier.slice(0, RECENT_NAMED);
  let answered = false;
  for (let i = 0; i < TRIES; i++) {
    const raw = await withPriority("filing", () => hub.ai.completeJson(`words:${date}`, WORD_SYSTEM, wordAsk(kind, named, pick()), { allow_cloud: false }));
    if (raw === null) break;
    answered = true;
    const got = parseModelWord(raw);
    if (!got) continue;
    if (used.has(got.word.toLowerCase())) { named.unshift(got.word); continue; }
    const again = wordFor(hub.store, date, kinds);
    if (again) return { word: again };
    return { word: hub.store.create("word", { date, ...got, category: kind }) };
  }
  return {
    word: null,
    problem: answered
      ? "The model did not come up with a usable word. Try again in a moment."
      : "The hub's local model did not answer, so there is no word yet. Try again in a moment.",
  };
}

/** Tries a day after another answer: a model that gives no usable word is not asked after every chat. */
const AFTER_ANSWER_TRIES = 2;

/**
 * When the day's word is made without a tap. The GPU may be shared with games, so the model works only when the owner
 * asks the app for something: the word comes right after the first answer the local model gives that day for anything
 * else (a chat, a capture's filing), while it is awake anyway, and from the Choose today's word button on Today. With
 * EA_BACKGROUND_AI=auto (a machine of its own) it is also made at 4 AM.
 */
export function startWordJob(hub: Hub): () => void {
  const make = (why: string) => {
    if (!hub.modules.on("words") || wordToday(hub)) return;
    buildWord(hub).then((r) => { if (r.problem) console.error(`[words] no word after ${why}: ${r.problem}`); }).catch((e) => console.error(`[words] failed: ${errCode(e)}`));
  };
  const tries = new Map<string, number>();
  const stopListening = hub.ai.onLocalAnswer((sessionId) => {
    if (sessionId.startsWith("words:")) return;
    const day = dayKey(new Date());
    const n = tries.get(day) ?? 0;
    if (n >= AFTER_ANSWER_TRIES || !hub.modules.on("words") || wordToday(hub)) return;
    tries.clear();
    tries.set(day, n + 1);
    // After the answer is on its way: the word waits its turn behind what the owner asked.
    setImmediate(() => make("an answer"));
  });
  const stopDaily = hub.cfg.backgroundAi === "auto" ? scheduleDaily("words", 4, 0, () => make("4 AM")) : () => {};
  return () => { stopListening(); stopDaily(); };
}
