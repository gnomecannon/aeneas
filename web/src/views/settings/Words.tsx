import { useId, useState } from "react";
import { ModuleGate } from "../../components/ModuleGate";
import { useModules } from "../../lib/modules";
import { DEFAULT_WORD_KINDS, WORDS_TEXT, saveWordKinds, useWordKinds } from "../../lib/words";
import { SubPage, errorText } from "./common";

/** The Settings menu row's line (the kinds of words as saved), or null while Word of the day is off. */
export function useWordsSummary(): string | null {
  const { on } = useModules();
  const words = on("words");
  const kinds = useWordKinds(words);
  return words ? kinds || DEFAULT_WORD_KINDS : null;
}

/**
 * Settings, Word of the day (CONTRACT.md, section 3, Word of the day): one field, Kinds of words, with its hint and
 * Save. The hub says in a sentence what is wrong with kinds it refuses. After a save that changed them, Today's word
 * is the newest one from the new kinds, so the earlier one stops showing (lib/words.ts `todayWord`).
 */
export function WordsPage() {
  return (
    <ModuleGate path="/settings/words">
      <SubPage path="/settings/words">
        <WordsSettings />
      </SubPage>
    </ModuleGate>
  );
}

function WordsSettings() {
  const saved = useWordKinds(true);
  /** What is typed, or null while the field shows what is saved. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const id = useId();
  const current = saved || DEFAULT_WORD_KINDS;
  const value = typed ?? current;

  const save = async () => {
    setBusy(true);
    setErr("");
    setDone(false);
    try {
      await saveWordKinds(value);
      setTyped(null);
      setDone(true);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="col" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div>
        <label htmlFor={`${id}-kinds`}>{WORDS_TEXT.kinds}</label>
        <textarea
          id={`${id}-kinds`}
          rows={3}
          value={value}
          aria-describedby={`${id}-hint`}
          onChange={(e) => { setTyped(e.target.value); setDone(false); }}
        />
        <div id={`${id}-hint`} className="muted small">{WORDS_TEXT.hint}</div>
      </div>
      <div className="row">
        <button type="submit" className="primary" disabled={busy || value === current}>{WORDS_TEXT.save}</button>
        {done && <span className="small" role="status">{WORDS_TEXT.saved}</span>}
      </div>
      {err && <div className="error" role="alert">{err}</div>}
    </form>
  );
}
