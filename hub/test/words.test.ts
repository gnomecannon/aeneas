import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Entity } from "@everythingapp/shared";
import { makeHub } from "./helpers.js";
import { scripted } from "./ai-helpers.js";
import { setBackendOverride, type AiMessage } from "../src/ai/backends.js";
import { DEFAULT_WORD_KINDS, buildWord, kindForDay, parseModelWord, readWordSettings, startWordJob, wordAsk, wordKindsList, wordToday } from "../src/words.js";
import { dayKey } from "../src/metrics.js";

/** A local model that answers each ask with the next text, and keeps what it was asked. */
function answering(texts: (string | Error)[]) {
  const b = scripted([() => ({ text: "" })]);
  const asked: AiMessage[][] = [];
  b.chat = async (msgs: AiMessage[]) => {
    asked.push(msgs.map((m) => ({ ...m })));
    const next = texts.shift();
    if (next instanceof Error || next === undefined) throw next ?? new Error("no more answers");
    return { text: next, usage: {} };
  };
  return Object.assign(b, { asked });
}

const answer = (word: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  word, part_of_speech: "Noun", pronunciation: "/ser-uhn-DIP-i-tee/",
  definition: "Finding something good without looking for it — a happy accident.",
  example: `Meeting her old friend on the train was pure ${word}.`,
  origin: "Coined by Horace Walpole in 1754.", ...extra,
});

test("words: the kinds of words, their rules and their turns", () => {
  assert.deepEqual(wordKindsList(""), [DEFAULT_WORD_KINDS]);
  assert.deepEqual(wordKindsList(" legal terms,  music   theory ;words from Latin\nLegal Terms, "), ["legal terms", "music theory", "words from Latin"]);
  assert.deepEqual(readWordSettings({ kinds: "" }), { kinds: DEFAULT_WORD_KINDS }, "empty is the default");
  assert.deepEqual(readWordSettings({ kinds: "legal terms\n music theory " }), { kinds: "legal terms, music theory" }, "lines become commas");
  for (const bad of [{}, { kinds: 3 }, null, { kinds: "a\u0007b" }, { kinds: "x".repeat(301) }, { kinds: Array.from({ length: 13 }, (_, i) => `kind ${i}`).join(", ") }, { kinds: "y".repeat(61) }]) {
    const r = readWordSettings(bad);
    assert.ok("problem" in r, JSON.stringify(bad));
  }
  // One a day, in the order typed: the day's number since 1970 picks.
  const kinds = ["a", "b", "c"];
  assert.equal(kindForDay(kinds, "1970-01-01"), "a");
  assert.equal(kindForDay(kinds, "1970-01-02"), "b");
  assert.equal(kindForDay(kinds, "1970-01-04"), "a");
  const week = ["2026-12-08", "2026-12-09", "2026-12-10"].map((d) => kindForDay(kinds, d));
  assert.equal(new Set(week).size, 3, "three days in a row, three kinds");
  assert.match(wordAsk("legal terms", ["estoppel", "laches"], "m"), /Kind of word: legal terms\.\n.*"m".*\nDo not pick any of these, used before: estoppel, laches\./);
  assert.doesNotMatch(wordAsk("x", [], "m"), /used before/);
});

test("words: the model's answer is taken only when it is a word with a meaning", () => {
  const w = parseModelWord("```json\n" + answer("serendipity") + "\n```")!;
  assert.deepEqual(w, {
    word: "serendipity", part_of_speech: "noun", pronunciation: "ser-uhn-DIP-i-tee",
    definition: "Finding something good without looking for it, a happy accident.",
    example: "Meeting her old friend on the train was pure serendipity.", origin: "Coined by Horace Walpole in 1754.",
  });
  assert.equal(parseModelWord(answer("non sequitur"))!.word, "non sequitur");
  assert.equal(parseModelWord(answer("laissez-faire"))!.word, "laissez-faire");
  assert.equal(parseModelWord(answer("serendipity", { example: "A sentence without it." }))!.example, undefined, "an example that does not use the word is dropped");
  assert.equal(parseModelWord(answer("run", { example: "She was running late." }))!.example, "She was running late.");
  assert.equal(parseModelWord(answer("serendipity", { origin: "" }))!.origin, undefined);
  for (const bad of ["no json here", "{}", answer("x"), answer("two words here now"), answer("word1"), answer("<b>bold</b>"), answer("serendipity", { definition: "" }), "[1,2]"]) {
    assert.equal(parseModelWord(bad), null, bad.slice(0, 40));
  }
});

test("words: today's word is made once from the day's kind, kept as a word item, and found again", async () => {
  const t = makeHub();
  const b = answering([answer("serendipity")]);
  setBackendOverride(b);
  try {
    assert.deepEqual(await (await t.api("/words/today")).json(), { word: null });
    const res = await t.api("/words/today", { method: "POST" });
    assert.equal(res.status, 200);
    const made = ((await res.json()) as { word: Entity }).word;
    assert.equal(made.kind, "word");
    assert.equal(made.fields.date, dayKey(new Date()));
    assert.equal(made.fields.word, "serendipity");
    assert.equal(made.fields.category, DEFAULT_WORD_KINDS);
    assert.equal(b.asked.length, 1);
    const ask = b.asked[0];
    assert.match(ask[0].content, /vocabulary word/);
    assert.match(ask[1].content, /^Kind of word: any good vocabulary word\./);
    // Asked again, the same word, without the model.
    assert.equal(((await (await t.api("/words/today", { method: "POST" })).json()) as { word: Entity }).word.id, made.id);
    assert.equal(((await (await t.api("/words/today")).json()) as { word: Entity }).word.id, made.id);
    assert.equal(b.asked.length, 1);
    // Two asks at once wait for one word.
    const t2 = makeHub();
    const b2 = answering([answer("petrichor")]);
    setBackendOverride(b2);
    try {
      const [x, y] = await Promise.all([buildWord(t2.hub), buildWord(t2.hub)]);
      assert.equal(x.word!.id, y.word!.id);
      assert.equal(b2.asked.length, 1);
    } finally { t2.cleanup(); }
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("words: a word used before and an answer that breaks a rule are asked again, 3 tries in all", async () => {
  const t = makeHub();
  const yesterday = new Date(Date.now() - 86_400_000);
  t.hub.store.create("word", { date: dayKey(yesterday), word: "Petrichor", definition: "The smell of rain on dry ground.", category: DEFAULT_WORD_KINDS });
  const b = answering([answer("petrichor"), "not json", answer("ephemeral")]);
  setBackendOverride(b);
  try {
    const r = await buildWord(t.hub);
    assert.equal(r.word!.fields.word, "ephemeral");
    assert.equal(b.asked.length, 3);
    assert.match(b.asked[0][1].content, /used before: Petrichor\./);
    assert.match(b.asked[1][1].content, /used before: petrichor, Petrichor\./, "the repeat is named in the next ask");
  } finally { setBackendOverride(null); t.cleanup(); }

  const t2 = makeHub();
  const b2 = answering(["no", "nope", "still no"]);
  setBackendOverride(b2);
  try {
    const r = await buildWord(t2.hub);
    assert.equal(r.word, null);
    assert.match(r.problem!, /did not come up with a usable word/);
    assert.equal(b2.asked.length, 3);
  } finally { setBackendOverride(null); t2.cleanup(); }

  const t3 = makeHub();
  setBackendOverride(answering([new Error("down")]));
  try {
    const r = await (await t3.api("/words/today", { method: "POST" })).json() as { word: null; problem: string };
    assert.equal(r.word, null);
    assert.match(r.problem, /did not answer/);
  } finally { setBackendOverride(null); t3.cleanup(); }
});

test("words: the settings are kept, refused with a sentence, and a change of kinds makes a new word for today", async () => {
  const t = makeHub();
  const b = answering([answer("serendipity"), answer("estoppel", { example: "The estoppel kept him from denying it." }), answer("ostinato", { example: "The ostinato ran under the whole song." })]);
  setBackendOverride(b);
  try {
    assert.deepEqual(await (await t.api("/words/settings")).json(), { kinds: DEFAULT_WORD_KINDS, default: DEFAULT_WORD_KINDS });
    const first = ((await (await t.api("/words/today", { method: "POST" })).json()) as { word: Entity }).word;
    const bad = await t.api("/words/settings", { method: "PUT", json: { kinds: "z".repeat(400) } });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /too long/);
    const put = await t.api("/words/settings", { method: "PUT", json: { kinds: "legal terms, music theory" } });
    assert.deepEqual(await put.json(), { kinds: "legal terms, music theory", default: DEFAULT_WORD_KINDS });
    const file = JSON.parse(fs.readFileSync(path.join(t.hub.cfg.dataDir, "words.json"), "utf8"));
    assert.deepEqual(file, { kinds: "legal terms, music theory" });
    // The word made from the old kinds is not today's any more.
    assert.deepEqual(await (await t.api("/words/today")).json(), { word: null });
    const second = ((await (await t.api("/words/today", { method: "POST" })).json()) as { word: Entity }).word;
    assert.notEqual(second.id, first.id);
    const kind = kindForDay(["legal terms", "music theory"], dayKey(new Date()));
    assert.equal(second.fields.category, kind);
    assert.match(b.asked[1][1].content, new RegExp(`^Kind of word: ${kind}\\.`));
    assert.match(b.asked[1][1].content, /used before: serendipity\./);
    assert.ok(t.hub.store.get(first.id), "the earlier word stays, as history");
    // Back to the default: the first word is today's again, with no new ask.
    await t.api("/words/settings", { method: "PUT", json: { kinds: "" } });
    assert.equal(((await (await t.api("/words/today")).json()) as { word: Entity }).word.id, first.id);
    assert.equal(b.asked.length, 2);
  } finally { setBackendOverride(null); t.cleanup(); }
});

test("words: off, every path answers 404", async () => {
  const t = makeHub();
  try {
    assert.equal((await t.api("/modules", { method: "PUT", json: { words: false } })).status, 200);
    for (const [method, p] of [["GET", "/words/today"], ["POST", "/words/today"], ["GET", "/words/settings"], ["PUT", "/words/settings"]] as const) {
      const res = await t.api(p, { method, ...(method === "PUT" ? { json: { kinds: "" } } : {}) });
      assert.equal(res.status, 404, `${method} ${p}`);
    }
  } finally { t.cleanup(); }
});

test("words: the word comes right after the first answer the local model gives for something else, never on its own", async () => {
  const t = makeHub();
  const b = answering(["{}", answer("ephemeral"), "{}", "{}"]);
  setBackendOverride(b);
  const stop = startWordJob(t.hub);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  try {
    await settle();
    assert.equal(b.asked.length, 0, "nothing asks the model on its own");
    await t.hub.ai.completeJson("filing:1", "You sort captures.", "Buy filters", { allow_cloud: false });
    for (let i = 0; i < 50 && !wordToday(t.hub); i++) await settle();
    assert.equal(wordToday(t.hub)!.fields.word, "ephemeral");
    assert.equal(b.asked.length, 2);
    assert.match(b.asked[1][0].content, /vocabulary word/);
    // With the day's word made, later answers ask nothing more.
    await t.hub.ai.completeJson("filing:2", "You sort captures.", "Call Alex", { allow_cloud: false });
    await settle();
    assert.equal(b.asked.length, 3);
  } finally { stop(); setBackendOverride(null); t.cleanup(); }

  // Off, or after 2 tries that gave nothing, no more asks that day.
  const t2 = makeHub();
  const b2 = answering(["{}", "no", "no", "no", "{}", "no", "no", "no", "{}", "{}"]);
  setBackendOverride(b2);
  const stop2 = startWordJob(t2.hub);
  try {
    for (let i = 0; i < 3; i++) {
      await t2.hub.ai.completeJson(`chat:${i}`, "s", "u", { allow_cloud: false });
      for (let j = 0; j < 10; j++) await settle();
    }
    assert.equal(b2.asked.length, 3 + 2 * 3, "three answers, two of them followed by three tries each");
    assert.equal(wordToday(t2.hub), null);
    await t2.api("/modules", { method: "PUT", json: { words: false } });
    await t2.hub.ai.completeJson("chat:x", "s", "u", { allow_cloud: false });
    await settle();
    assert.equal(b2.asked.length, 10);
  } finally { stop2(); setBackendOverride(null); t2.cleanup(); }
});
