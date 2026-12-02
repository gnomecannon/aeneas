import { plainError } from "../lib/errors";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Entity } from "@everythingapp/shared";
import { capture, type CaptureResult } from "../sync/actions";
import { hideCurrentWindow, isTauri } from "../tauri/bridge";
import { enterShortcut, showKeyboardHints } from "../lib/keyboardHints";
import { fmtDateTime } from "../lib/time";
import { useDictation } from "../lib/useDictation";
import { useEntities, useEntity } from "../sync/hooks";
import { DIARY_DAY_START, diaryToday } from "../lib/today";
import { soFar } from "../lib/todayBoard";
import { useLocalDate } from "../lib/useLocalDate";
import { HumRecorder } from "../components/Hum";
import { HumSongIcon } from "../components/HumSongIcon";
import { useModules } from "../lib/modules";
import { engine } from "../sync/engine";
import { DictationNotice } from "../components/DictationNotice";

function describe(e: Entity): string {
  const f = e.fields as Record<string, unknown>;
  switch (e.kind) {
    case "task":
      return f.remind_at ? `task: ${f.title}, reminds ${fmtDateTime(String(f.remind_at))}` : `task: ${f.title}`;
    case "note":
      return `note: ${f.title} (${f.path})`;
    case "log":
      return `log: ${f.type} ${f.value}`;
    case "fact":
      return `fact: ${f.key} = ${f.value}`;
    default:
      return e.kind;
  }
}

export function Capture({ mini = false }: { mini?: boolean }) {
  const [text, setText] = useState("");
  const { on } = useModules();
  const [humming, setHumming] = useState(false);
  const [hummed, setHummed] = useState<Entity | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CaptureResult | null>(null);
  // The saved capture as it changes: the assistant files it in the background and says what it did.
  const live = useEntity(result?.capture?.id);
  const filing = String((live ?? result?.capture)?.fields.filing ?? "");
  const [err, setErr] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // Set when dictation added text, so the capture is tagged as voice.
  const [usedVoice, setUsedVoice] = useState(false);
  const dictation = useDictation((t) => {
    if (!t) return;
    setText((cur) => (cur.trim() ? `${cur.trimEnd()} ${t}` : t));
    setUsedVoice(true);
  }, isTauri);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  // What was captured today so far (the diary's lines), shown beside the box: what is already down is in sight
  // while the next thing is typed. The small capture window has no room for it.
  const diaryDay = useLocalDate(DIARY_DAY_START);
  const diaryNotes = useEntities("note", (e) => !mini && String(e.fields.path ?? "").startsWith("Diary/"), [mini]);
  const diary = useMemo(() => (mini ? null : diaryToday(diaryNotes, new Date())), [diaryNotes, diaryDay, mini]);
  const said = useMemo(() => soFar({ diary, tasks: [], logs: [], now: new Date() }), [diary]);

  // Every capture is sorted: written into the day's diary, then filed by the assistant. Nothing waits to be sorted by hand.
  const save = async () => {
    if (dictation.listening) dictation.stop();
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await capture(t, usedVoice ? "voice" : undefined);
      setResult(r);
      setText("");
      setUsedVoice(false);
      ref.current?.focus();
      if (mini && isTauri) setTimeout(() => void hideCurrentWindow(), 900);
    } catch (e) {
      setErr(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void save();
    }
    if (e.key === "Escape" && mini && isTauri) void hideCurrentWindow();
  };

  return (
    <div>
      {!mini && <h1>Capture</h1>}
      <div className={mini ? "" : "capture-cols"}>
      <div>
      <textarea
        ref={ref}
        value={dictation.listening && dictation.interim ? `${text}${text ? " " : ""}${dictation.interim}` : text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        placeholder={dictation.listening ? "Listening. Tap Stop when you are done." : "What is on your mind"}
        rows={mini ? 5 : 8}
        aria-label="Capture text"
        data-capture=""
        className={mini ? undefined : "capture-box"}
      />
      {/* As in Drafts and Notes: the voice buttons small on the left, Save on the right, right under the words. */}
      <div className="actions capture-actions">
        {dictation.supported && on("voice") && (
          <button type="button" className={`small${dictation.listening ? " danger" : ""}`} onClick={dictation.toggle} aria-pressed={dictation.listening}>
            {dictation.listening ? "Stop" : "Dictate"}
          </button>
        )}
        {on("music") && engine.client && (
          <button type="button" className={`small${humming ? " on" : ""}`} aria-pressed={humming} onClick={() => { setHumming(!humming); setHummed(null); }}>
            <HumSongIcon /> Hum Song
          </button>
        )}
        {mini && isTauri && (
          <button className="small ghost" onClick={() => hideCurrentWindow()}>
            Close
          </button>
        )}
        <button className="primary capture-save" onClick={() => save()} disabled={busy || !text.trim()}>
          Save
        </button>
      </div>
      <p className="muted small capture-note">Saved to today's diary, then filed for you.{showKeyboardHints() ? ` ${enterShortcut()} saves.` : ""}</p>
      {humming && (
        <div className="card" style={{ marginTop: 12 }}>
          <HumRecorder fromCapture onDone={(idea) => { setHumming(false); setHummed(idea); }} />
        </div>
      )}
      {hummed && (
        <div className="card small" style={{ marginTop: 12 }}>
          Hummed song: in <a href={`#/music/${hummed.id}`}>Song ideas</a>. The melody, the rhythm and the MIDI file are there in a few seconds.
        </div>
      )}
      <DictationNotice d={dictation} />
      {(err || dictation.error) && <div className="error">{err || dictation.error}</div>}
      {result && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="small muted">
            Saved{result.offline ? " locally, will sync" : ""}
            {result.suggested_kind && result.suggested_kind !== "none" && !result.created.length ? `, looks like a ${result.suggested_kind}` : ""}
          </div>
          {filing === "pending" ? (
            <div>Saved to your diary. Filing it now.</div>
          ) : filing === "done" && live ? (
            <div>
              Filed: {String(live.fields.filed ?? "Diary only")}
              {typeof live.fields.thread === "string" && <> <a className="small" href={`#/assistant/${live.fields.thread}`} title="Open the chat that filed this, to correct it">Fix</a></>}
            </div>
          ) : filing === "failed" ? (
            <div>Saved to your diary. It will be filed when the assistant is back.</div>
          ) : result.created.length > 0 ? (
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {result.created.map((c) => (
                <li key={c.id}>{describe(c)}</li>
              ))}
            </ul>
          ) : (
            <div>
              {result.offline ? "It is sorted when the hub is back." : <>In <a href="#/inbox">Unsorted Info</a>.</>}
            </div>
          )}
        </div>
      )}
      </div>
      {!mini && (
        <aside className="card capture-today" aria-label="Captured today">
          {/* "Captured today", as the Apple apps call it: Today's own "Today so far" card also lists what was done and logged. */}
          <h2>Captured today {diary && <a href={`#/notes/${diary.id}`} className="small">Open today's diary</a>}</h2>
          {said.length > 0 ? (
            <ol className="sofar-list">
              {said.map((r) => (
                <li key={r.key} className="sofar-row">
                  <span className="time">{r.time}</span>
                  <span className="text">{r.text}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Nothing captured today yet.</p>
          )}
        </aside>
      )}
      </div>
    </div>
  );
}
