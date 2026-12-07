import { useCallback, useEffect, useRef, useState } from "react";
import { INSTANT_TEXTS, barActionId, barAdd, barWhere, instantApproved, instantResultLine, instantRootLine, readInstantAction, type InstantAction, type InstantNeedsApproval, type InstantRun } from "@everythingapp/shared";
import { useEntity } from "../sync/hooks";
import { engine } from "../sync/engine";
import { copyText } from "../sync/memory";
import { uuid } from "../sync/edits";
import type { PreflightCheck } from "../sync/api";
import { plainError } from "../lib/errors";
import { useEscape } from "../lib/keys";
import { fmtDateTime } from "../lib/time";
import { useFeel, updateFeel } from "../feel/store";
import {
  INSTANT_UI, closeInstantSheet, followInstantRun, hostOs, instantApproveBodyOf, instantNeedsLine, instantPressFace, instantWhere,
  isHostCommandsOff, setHostCommands, useInstantHosts, useInstantSheet,
} from "../lib/instantActions";
import { SlideToRun } from "./SlideToRun";
import { ActionIcon } from "./ScreenIcon";

/** The sheet of whichever action was pressed (the bar, Instant actions, a machine's page). Shell draws it once. */
export function InstantActionSheetHost() {
  const id = useInstantSheet();
  if (!id) return null;
  return <InstantActionSheet key={id} id={id} onClose={closeInstantSheet} />;
}

/** The words of the run slide and the save slide (packages/shared `INSTANT_TEXTS`), with no line under them. */
export const RUN_SLIDE = { label: INSTANT_TEXTS.slideRun, running: INSTANT_TEXTS.running, skip: null, aria: INSTANT_UI.runSlideAria } as const;
export const SAVE_SLIDE = { label: INSTANT_TEXTS.slideSave, running: INSTANT_TEXTS.saving, skip: null, aria: INSTANT_UI.saveSlideAria } as const;

/**
 * The hub's pre-flight lines for a destructive command (`POST /preflight`, the same table the assistant uses), asked
 * while `wanted`; `waitMs` lets typing settle first (the editor asks about the command as it is written).
 */
export function usePreflight(command: string | undefined, wanted: boolean, waitMs = 0): PreflightCheck | null {
  const [check, setCheck] = useState<PreflightCheck | null>(null);
  useEffect(() => {
    if (!wanted || !command?.trim() || !engine.client) { setCheck(null); return; }
    let live = true;
    const c = engine.client;
    const t = setTimeout(() => { c.preflight(command).then((r) => { if (live) setCheck(r); }, () => undefined); }, waitMs);
    return () => { live = false; clearTimeout(t); };
  }, [command, wanted, waitMs]);
  return check;
}

/**
 * What to know before a command runs: the pre-flight lines in the danger color while its risk is high (a general line
 * until the hub's own come, or when they cannot), and how to undo it. `check`: the editor's own pre-flight of the
 * command as written, which the stored risk does not describe yet.
 */
export function BeforeItRuns({ action, check: given }: { action: InstantAction; check?: PreflightCheck | null }) {
  const own = given === undefined;
  const fetched = usePreflight(action.command, own && action.risk === "high");
  const check = own ? fetched : given;
  const high = own ? action.risk === "high" : !!given?.destructive;
  return (
    <>
      {high && (
        <div className="callout ia-preflight small" role="note" aria-label={INSTANT_UI.preflightTitle}>
          {check?.destructive ? (
            <>
              <div>{check.backup}</div>
              <div>{check.verify}</div>
              <div>{check.rollback}</div>
            </>
          ) : (
            <div>This command can change or remove things that are hard to get back. Read it before you slide.</div>
          )}
        </div>
      )}
      {action.rollback && (
        <div className="col ia-undo">
          <div className="small muted">{INSTANT_UI.undoLine}</div>
          <pre className="ia-command">{action.rollback}</pre>
        </div>
      )}
    </>
  );
}

/**
 * A run's result as every place shows it: the shared result line, then its exit code and when it started, and the
 * output with Copy. `output`: the text, undefined while it is not asked for yet, null once the hub no longer keeps it.
 */
export function RunResult({ run, timeoutS, output }: { run: InstantRun; timeoutS: number; output: string | null | undefined }) {
  const [copied, setCopied] = useState(false);
  const line = instantResultLine(run, timeoutS);
  const tone = run.state === "done" ? "ok" : run.state === "running" ? "" : "danger";
  return (
    <div className="col ia-result">
      <div className={`ia-result-line${tone ? ` ${tone}` : ""}`} role="status">{line}</div>
      {run.state !== "running" && (
        <div className="small muted">
          {INSTANT_UI.exitCode(run.exit_code)} {INSTANT_UI.started(fmtDateTime(run.started_at))}
        </div>
      )}
      {output === null && run.state !== "running" && <div className="small muted">{INSTANT_UI.outputGone}</div>}
      {typeof output === "string" && (
        output ? (
          <>
            <div className="row between">
              <span className="small muted">{INSTANT_UI.output}</span>
              <button type="button" className="small" onClick={() => void copyText(output).then((ok) => { setCopied(ok); if (ok) setTimeout(() => setCopied(false), 1500); })}>
                {copied ? INSTANT_UI.copied : INSTANT_TEXTS.copy}
              </button>
            </div>
            <pre className="ia-output" tabIndex={0} aria-label={INSTANT_UI.output}>{output}</pre>
          </>
        ) : run.state !== "running" ? <div className="small muted">{INSTANT_UI.noOutput}</div> : null
      )}
    </div>
  );
}

/** Add to bottom bar (`barAdd`): the first free place of the second row, else the first; or the words for a full bar. */
export function AddToBar({ id }: { id: string }) {
  const { bar } = useFeel();
  const [said, setSaid] = useState("");
  const place = barActionId(id);
  if (barWhere(bar, place)) return <div className="small muted" role="status">{said || INSTANT_UI.inBar}</div>;
  return (
    <div className="row">
      <button
        type="button"
        className="small"
        onClick={() => {
          const next = barAdd(bar, place);
          if (!next) { setSaid(INSTANT_TEXTS.barFull); return; }
          setSaid(INSTANT_UI.addedToBar);
          updateFeel({ bar: next });
        }}
      >
        {INSTANT_TEXTS.addToBar}
      </button>
      {said && <span className="small muted" role="status">{said}</span>}
    </div>
  );
}

/** Slide up to save for an action as it is stored: the save goes to the hub, and its answer becomes this device's copy. */
export async function saveForRunning(id: string, action: InstantAction): Promise<void> {
  const c = engine.client;
  if (!c) throw new Error("Not connected to a hub.");
  try {
    const { action: saved } = await c.instantApprove(id, instantApproveBodyOf(action));
    await engine.absorb([saved]);
  } catch (e) {
    if (isHostCommandsOff(e)) setHostCommands(false);
    throw e;
  }
}

/**
 * An action's sheet (CONTRACT.md, Tech: instant actions): its title and machine, Show command, the pre-flight lines
 * when it is destructive, then Slide up to run; while it is not saved for running, the reason and Slide up to save
 * first. A run is followed until it ends: the result line, exit code, time and output with Copy. One press is one
 * run: a lost answer is followed, never sent again (`HubClient.instantPress`). Closing the sheet leaves a run going.
 */
export function InstantActionSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const e = useEntity(id);
  const [missing, setMissing] = useState(false);
  const action = e && !e.deleted_at ? readInstantAction(e.fields) : null;
  const approved = !!e && instantApproved(e.fields);
  const { hosts } = useInstantHosts(engine.client);
  const [needs, setNeeds] = useState<InstantNeedsApproval | null>(null);
  const [showCommand, setShowCommand] = useState<boolean | null>(null);
  const [run, setRun] = useState<InstantRun | null>(null);
  const [output, setOutput] = useState<string | null | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [ask, setAsk] = useState<{ pressedAt: number; before: string | null } | null>(null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  /** Ends what this sheet asks the hub when it closes (a run itself goes on). Made in the effect, so a remount gets a fresh one. */
  const stop = useRef<AbortController | null>(null);

  useEscape(useCallback(onClose, [onClose]));
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const ac = new AbortController();
    stop.current = ac;
    return () => ac.abort();
  }, []);
  // An action this device has not had yet (pressed in the bar right after another device made it): ask the hub.
  useEffect(() => {
    if (e !== undefined || missing) return;
    const t = setTimeout(() => { void engine.refetch(id).catch(() => undefined).finally(() => setMissing(true)); }, 400);
    return () => clearTimeout(t);
  }, [e, id, missing]);

  // Not saved for running (as this device knows it, or as the hub just said): the save slide first.
  const mustSave = !!action && (needs !== null || !approved);
  // The command shows at once while it waits to be saved: it is what the slide saves.
  const commandShown = showCommand ?? mustSave;

  // Follow a run while it goes, then take its output.
  const runId = run?.id;
  const running = run?.state === "running";
  useEffect(() => {
    const c = engine.client;
    if (!c || !runId) return;
    const ac = new AbortController();
    void (async () => {
      const last = await followInstantRun(c, id, runId, {
        signal: ac.signal,
        onRun: (r) => { setRun(r); setOutput(r.output ?? (r.state === "running" ? undefined : null)); setNote((n) => (n === INSTANT_UI.followTrouble ? "" : n)); },
        onTrouble: () => setNote(INSTANT_UI.followTrouble),
      });
      if (!last && !ac.signal.aborted) setOutput(null);
    })();
    return () => ac.abort();
    // Once per run: following goes on by itself until the run ends.
  }, [runId, id]);

  const before = () => run?.id ?? action?.last_run?.id ?? null;

  const take = (face: ReturnType<typeof instantPressFace>) => {
    setNote(face.note ?? "");
    setErr(face.error ?? "");
    if (face.needs) setNeeds(face.needs);
    if (face.run) { setOutput(face.run.output); setRun(face.run); }
  };

  const press = async () => {
    const c = engine.client;
    if (!c) { setErr("Not connected to a hub."); return; }
    const pressedAt = Date.now();
    const known = before();
    setStarting(true);
    setErr("");
    setNote("");
    try {
      const p = await c.instantPress(id, { requestId: uuid(), pressedAt, before: known, signal: stop.current?.signal });
      if (p.kind === "refused" && /commands on machines are off/i.test(p.error)) setHostCommands(false);
      if (p.kind === "unknown") setAsk({ pressedAt, before: known });
      take(instantPressFace(p));
    } catch (x) {
      if (!stop.current?.signal.aborted) setErr(plainError(x));
    } finally {
      setStarting(false);
    }
  };

  const checkAgain = async () => {
    const c = engine.client;
    if (!c || !ask) return;
    setStarting(true);
    try {
      const p = await c.instantAfterLost(id, { ...ask, signal: stop.current?.signal });
      if (p.kind !== "unknown") setAsk(null);
      take(instantPressFace(p));
    } finally {
      setStarting(false);
    }
  };

  const save = async () => {
    if (!action) return;
    setErr("");
    try {
      await saveForRunning(id, action);
      setNeeds(null);
      setNote("");
    } catch (x) {
      setErr(plainError(x));
    }
  };

  const os = action ? hostOs(hosts, action.host) : undefined;
  const high = action?.risk === "high";
  return (
    <div className="sheet-back" onClick={onClose}>
      <div ref={box} tabIndex={-1} className="sheet ia-sheet" role="dialog" aria-modal="true" aria-labelledby="ia-sheet-title" onClick={(ev) => ev.stopPropagation()}>
        {!action ? (
          <>
            <h2 id="ia-sheet-title">{INSTANT_TEXTS.one}</h2>
            <div className="muted" role="status">{e === undefined && !missing ? INSTANT_UI.loading : INSTANT_UI.gone}</div>
          </>
        ) : (
          <>
            <h2 id="ia-sheet-title" className={`ia-title tone-${action.color}`}>
              <ActionIcon icon={action.icon} />
              <span>{action.title}</span>
            </h2>
            <div className="muted small">{instantWhere(action, os)}</div>
            {action.as_root && <div className="small">{instantRootLine(action)}</div>}
            <div>
              <button type="button" className="small ghost" aria-expanded={commandShown} onClick={() => setShowCommand(!commandShown)}>
                {INSTANT_TEXTS.showCommand}
              </button>
            </div>
            {commandShown && <pre className="ia-command" aria-label={INSTANT_UI.command}>{action.command}</pre>}
            <BeforeItRuns action={action} />
            {mustSave ? (
              <div className="col">
                <div className="small">{instantNeedsLine(needs)}</div>
                <SlideToRun key="save" onRun={save} danger={high} texts={SAVE_SLIDE} />
              </div>
            ) : ask ? (
              <div className="row">
                <button type="button" className="small primary" disabled={starting} onClick={() => void checkAgain()}>{INSTANT_UI.checkAgain}</button>
              </div>
            ) : (
              <SlideToRun key="run" onRun={press} running={starting || running} danger={high} texts={RUN_SLIDE} />
            )}
            {note && <div className="small muted" role="status">{note}</div>}
            {err && <div className="error small" role="alert">{err}</div>}
            {run && <RunResult run={run} timeoutS={action.timeout_s} output={output} />}
          </>
        )}
        <div className="row sheet-foot">
          <button type="button" onClick={onClose}>{INSTANT_TEXTS.close}</button>
        </div>
      </div>
    </div>
  );
}
