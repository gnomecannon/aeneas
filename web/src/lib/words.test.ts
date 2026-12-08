import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Entity } from "@everythingapp/shared";
import { DEFAULT_WORD_KINDS, WORDS_TEXT, inKinds, todayWord, wordKinds, wordParts } from "./words";

let n = 0;
function word(fields: Record<string, unknown>, over: Partial<Entity> = {}): Entity {
  n += 1;
  return {
    id: `w${n}`, kind: "word", space: "personal", fields: { word: "petrichor", definition: "A smell after rain.", ...fields }, field_ts: {},
    created_at: `2026-12-08T0${n % 10}:00:00Z`, updated_at: "", deleted_at: null, ...over,
  } as unknown as Entity;
}

describe("the kinds of words", () => {
  it("splits at commas, semicolons and line breaks, trimmed, empty ones dropped", () => {
    expect(wordKinds("legal terms, music theory; words from Latin")).toEqual(["legal terms", "music theory", "words from Latin"]);
    expect(wordKinds("  legal terms ,\n\n music   theory \r\n;;")).toEqual(["legal terms", "music theory"]);
    expect(wordKinds("Music theory, music theory")).toEqual(["Music theory"]);
  });
  it("is the default when there are none", () => {
    expect(wordKinds("")).toEqual([DEFAULT_WORD_KINDS]);
    expect(wordKinds(" , ;\n")).toEqual([DEFAULT_WORD_KINDS]);
    expect(wordKinds(null)).toEqual([DEFAULT_WORD_KINDS]);
    expect(DEFAULT_WORD_KINDS).toBe("any good vocabulary word");
  });
});

describe("today's word", () => {
  const kinds = wordKinds("legal terms, music theory");
  it("is the newest one for today whose kind is one of the owner's kinds now, case ignored", () => {
    const older = word({ date: "2026-12-08", category: "legal terms", word: "estoppel" }, { created_at: "2026-12-08T04:00:00Z" });
    const newer = word({ date: "2026-12-08", category: "Music Theory", word: "cadence" }, { created_at: "2026-12-08T09:00:00Z" });
    const yesterday = word({ date: "2026-12-07", category: "legal terms" }, { created_at: "2026-12-08T10:00:00Z" });
    expect(todayWord([older, newer, yesterday], "2026-12-08", kinds)?.fields.word).toBe("cadence");
    expect(todayWord([newer, older], "2026-12-08", kinds)?.fields.word).toBe("cadence");
    expect(todayWord([older, newer, yesterday], "2026-12-09", kinds)).toBeNull();
  });
  it("is not a word picked before the kinds changed", () => {
    const before = word({ date: "2026-12-08", category: "any good vocabulary word" }, { created_at: "2026-12-08T11:00:00Z" });
    expect(todayWord([before], "2026-12-08", kinds)).toBeNull();
    expect(todayWord([before], "2026-12-08", wordKinds(""))).toBe(before);
    const after = word({ date: "2026-12-08", category: "legal terms" }, { created_at: "2026-12-08T03:00:00Z" });
    expect(todayWord([before, after], "2026-12-08", kinds)).toBe(after);
  });
  it("leaves out deleted words, and takes any kind while the kinds are not known yet", () => {
    const gone = word({ date: "2026-12-08", category: "legal terms" }, { deleted_at: "2026-12-08T12:00:00Z" });
    expect(todayWord([gone], "2026-12-08", kinds)).toBeNull();
    const any = word({ date: "2026-12-08", category: "words from Latin" });
    expect(todayWord([any], "2026-12-08", null)).toBe(any);
    expect(inKinds(any, null)).toBe(true);
    expect(inKinds(any, kinds)).toBe(false);
  });
});

describe("Word of the day card", () => {
  it("shows the word, its part of speech and respelling on one line, the meaning, the example in quotes and the origin", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { WordView } = await import("../components/WordCard");
    const w = word({
      date: "2026-12-08", category: "any good vocabulary word", word: "petrichor", part_of_speech: "noun", pronunciation: "PET-ri-kor",
      definition: "The earthy smell after rain.", example: "Robin stepped outside to breathe in the petrichor.", origin: "From Greek petra, stone.",
    });
    expect(wordParts(w).line).toBe("noun · PET-ri-kor");
    const html = renderToStaticMarkup(createElement(WordView, { word: w, busy: false, problem: null, onChoose: () => {} }));
    expect(html).toContain(`<h2>${WORDS_TEXT.title}</h2>`);
    expect(html).toContain('<p class="word-word" lang="en">petrichor</p>');
    expect(html).toContain('<p class="word-line">noun · PET-ri-kor</p>');
    expect(html).toContain('<p class="word-meaning">The earthy smell after rain.</p>');
    expect(html).toContain('<p class="word-example">“Robin stepped outside to breathe in the petrichor.”</p>');
    expect(html).toContain('<p class="word-origin">From Greek petra, stone.</p>');
    expect(html).not.toContain(WORDS_TEXT.choose);
    // What a word does not have is left out.
    const bare = renderToStaticMarkup(createElement(WordView, { word: word({ date: "2026-12-08", category: "x", pronunciation: "PET-ri-kor" }), busy: false, problem: null, onChoose: () => {} }));
    expect(bare).toContain('<p class="word-line">PET-ri-kor</p>');
    expect(bare).not.toContain("word-example");
    expect(bare).not.toContain("word-origin");
  });

  it("with no word offers Choose today's word, says Choosing today's word... meanwhile, and shows a problem with the button again", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { WordView } = await import("../components/WordCard");
    const view = (busy: boolean, problem: string | null) => renderToStaticMarkup(createElement(WordView, { word: null, busy, problem, onChoose: () => {} }));
    expect(view(false, null)).toContain('<button type="button" class="small">Choose today&#x27;s word</button>');
    expect(WORDS_TEXT.choose).toBe("Choose today's word");
    const busy = view(true, null);
    expect(busy).toContain('<p class="word-wait" role="status">Choosing today&#x27;s word...</p>');
    expect(busy).not.toContain("<button");
    const problem = view(false, "The model on your hub did not answer. Try again in a few minutes.");
    expect(problem).toContain("The model on your hub did not answer. Try again in a few minutes.");
    expect(problem).toContain("Choose today&#x27;s word");
  });
});

describe("Word of the day words", () => {
  it("are the contract's, with no dashes", () => {
    expect(WORDS_TEXT.kinds).toBe("Kinds of words");
    expect(WORDS_TEXT.hint).toBe("Separate kinds with commas, for example: legal terms, music theory, words from Latin. Each day takes the next kind in turn.");
    expect(WORDS_TEXT.choosing).toBe("Choosing today's word...");
    const files = ["lib/words.ts", "components/WordCard.tsx", "views/settings/Words.tsx"].map((f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8"));
    for (const f of files) expect(f).not.toMatch(/[\u2013\u2014]/);
  });
});
