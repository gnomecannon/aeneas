import { useEffect, useState } from "react";
import type { Entity } from "@everythingapp/shared";
import { engine } from "../sync/engine";
import { useEntities, useHubReady } from "../sync/hooks";
import { plainError } from "../lib/errors";
import { WORDS_TEXT, todayWord, useWordKinds, wordKinds, wordParts } from "../lib/words";

/**
 * Today's Word of the day card (part `word`, drawn while module `words` is on). The word is the newest synced `word`
 * item for today from one of the owner's kinds of words, so one the hub makes on its own (after the owner's first chat
 * or capture of the day) shows as soon as it syncs. While sync has none, the hub is asked once which word it has
 * (`GET /words/today`, which never wakes the model). With no word yet the card offers Choose today's word, the only
 * thing here that asks the model (`POST /words/today`).
 */
export function WordCard({ date }: { date: string }) {
  const words = useEntities("word", (e) => e.fields.date === date, [date]);
  const kindsText = useWordKinds(true);
  const kinds = kindsText === null ? null : wordKinds(kindsText);
  const synced = todayWord(words, date, kinds);
  const ready = useHubReady();
  /** The hub's own answer for today, from GET or Choose today's word: its day and its kinds decided it. */
  const [asked, setAsked] = useState<Entity | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A new day, or new kinds: the hub's earlier answer is not today's word any more.
  useEffect(() => {
    setAsked(null);
    setProblem(null);
  }, [date, kindsText]);

  const has = !!synced;
  useEffect(() => {
    const c = engine.client;
    if (has || !ready || !c) return;
    let live = true;
    c.wordToday().then((r) => { if (live && r.word) setAsked(r.word); }, () => undefined);
    return () => { live = false; };
  }, [has, ready, date, kindsText]);

  const choose = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const c = engine.client;
      if (!c) throw new Error("Not connected to a hub");
      const r = await c.chooseWordToday();
      if (r.word) setAsked(r.word);
      else setProblem(r.problem || WORDS_TEXT.noWord);
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  return <WordView word={synced ?? asked} busy={busy} problem={problem} onChoose={() => void choose()} />;
}

/**
 * What the card draws: the word large, then the part of speech and the respelling on one line, the meaning, the example
 * in quotes and the origin in small type. With no word: "Choosing today's word..." while it is chosen, else the problem
 * (when the last try had one) and the button.
 */
export function WordView({ word, busy, problem, onChoose }: { word: Entity | null; busy: boolean; problem: string | null; onChoose: () => void }) {
  const w = word ? wordParts(word) : null;
  return (
    <section className="card tcard word" aria-label={WORDS_TEXT.title}>
      <h2>{WORDS_TEXT.title}</h2>
      {w ? (
        <>
          <p className="word-word" lang="en">{w.word}</p>
          {w.line && <p className="word-line">{w.line}</p>}
          <p className="word-meaning">{w.meaning}</p>
          {w.example && <p className="word-example">{`“${w.example}”`}</p>}
          {w.origin && <p className="word-origin">{w.origin}</p>}
        </>
      ) : busy ? (
        <p className="word-wait" role="status">{WORDS_TEXT.choosing}</p>
      ) : (
        <>
          {problem && <p className="word-problem" role="status">{problem}</p>}
          <button type="button" className="small" onClick={onChoose}>{WORDS_TEXT.choose}</button>
        </>
      )}
    </section>
  );
}
