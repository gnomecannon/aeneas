import { Hono } from "hono";
import type { Hub } from "../hub.js";
import { readJsonObject } from "../http.js";
import { DEFAULT_WORD_KINDS, buildWord, saveWordSettings, wordSettings, wordToday } from "../words.js";

/**
 * Word of the day (words.ts; CONTRACT.md, Word of the day). Module `words`: off, these answer 404 like every route of a
 * module that is off.
 */
export function wordRoutes() {
  const r = new Hono<{ Variables: { hub: Hub } }>();

  /** Today's word, or null when none is made yet. */
  r.get("/words/today", (c) => c.json({ word: wordToday(c.get("hub")) }));

  /** Today's word, made now when there is none (it waits for the model); `problem` says why there is none. */
  r.post("/words/today", async (c) => c.json(await buildWord(c.get("hub"))));

  r.get("/words/settings", (c) => c.json({ ...wordSettings(c.get("hub")), default: DEFAULT_WORD_KINDS }));

  r.put("/words/settings", async (c) => c.json({ ...saveWordSettings(c.get("hub"), await readJsonObject(c)), default: DEFAULT_WORD_KINDS }));

  return r;
}
