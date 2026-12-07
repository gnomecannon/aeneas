import { useEffect, useMemo, useState } from "react";
import {
  INSTANT_COLORS, INSTANT_ICONS, INSTANT_LIMITS, INSTANT_TEXTS, instantApproved, instantClearsApproval, instantDurationWords, instantRootLine, instantRootOffered, instantShellLabel, instantShellsFor,
  readInstantAction, type Entity, type InstantAction, type InstantHost, type InstantRun,
} from "@everythingapp/shared";
import { useEntities, useEntity } from "../sync/hooks";
import { createEntity, softDelete, updateEntity, uuid } from "../sync/edits";
import { engine } from "../sync/engine";
import { plainError } from "../lib/errors";
import { go } from "../lib/router";
import { fmtDateTime } from "../lib/time";
import {
  INSTANT_COLOR_LABELS, INSTANT_ICON_LABELS, INSTANT_UI, OS_NAMES, hostOs, instantApproveBody, instantDraftFrom, instantDraftPatch,
  instantDraftProblems, instantFieldsOf, instantLastRunLine, isHostCommandsOff, openInstantSheet, plainLines, setHostCommands,
  useHostCommands, useInstantHosts, type InstantDraft, type InstantDraftField,
} from "../lib/instantActions";
import { AddToBar, BeforeItRuns, RunResult, SAVE_SLIDE, usePreflight } from "../components/InstantActionSheet";
import { SlideToRun } from "../components/SlideToRun";
import { ActionIcon } from "../components/ScreenIcon";

/**
 * Tech, Instant actions (since 2026-12-05, CONTRACT.md Tech: instant actions): buttons that each run one saved command
 * on one of your machines, after a slide. The list (each with its machine and last run; a press opens its sheet), an
 * action's page (what it runs, recent runs, Add to bottom bar, Delete with Undo) and the editor (Save as draft through
 * sync, or Slide up to save, which the hub records as approved).
 */
export function InstantActions({ id, sub, host }: { id?: string; sub?: string; host?: string | null }) {
  if (id === "new") return <ActionEditor host={host} />;
  if (id && sub === "edit") return <ActionEditor id={id} />;
  if (id) return <ActionPage id={id} />;
  return <ActionList />;
}

// The last Delete, for its Undo bar on the list (the page that deleted is gone by then).
let lastDeleted: { entity: Entity; title: string } | null = null;
const deletedListeners = new Set<() => void>();
function setLastDeleted(v: typeof lastDeleted) {
  lastDeleted = v;
  deletedListeners.forEach((f) => f());
}
function useLastDeleted() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((x) => x + 1);
    deletedListeners.add(f);
    return () => { deletedListeners.delete(f); };
  }, []);
  useEffect(() => {
    if (!lastDeleted) return;
    const t = setTimeout(() => setLastDeleted(null), 10_000);
    return () => clearTimeout(t);
  }, [lastDeleted]);
  return lastDeleted;
}

const byTitle = (a: Entity, b: Entity) => String(a.fields.title ?? "").localeCompare(String(b.fields.title ?? ""));

/** One action as a row: a press opens its sheet; Details opens its page. Shared with a machine's page. */
export function ActionRow({ e, showHost = true }: { e: Entity; showHost?: boolean }) {
  const a = readInstantAction(e.fields);
  if (!a) return null;
  const approved = instantApproved(e.fields);
  return (
    <div className="item ia-row">
      <button type="button" className="ia-press" onClick={() => openInstantSheet(e.id)} aria-haspopup="dialog">
        <span className={`ia-icon tone-${a.color}`}><ActionIcon icon={a.icon} /></span>
        <span className="body">
          <span className="t">{a.title}</span>
          <span className="meta">
            {showHost && <span className="mono">{a.host}</span>}
            <span>{instantLastRunLine(a)}</span>
            {!approved && <span className="warn">{INSTANT_UI.notApproved}</span>}
          </span>
        </span>
      </button>
      <a href={`#/actions/${e.id}`} className="small ia-details">{INSTANT_UI.details}</a>
    </div>
  );
}

function HostCommandsOff() {
  const on = useHostCommands(engine.client);
  if (on) return null;
  return <div className="callout hint small" role="note">{INSTANT_UI.hostsOff}</div>;
}

function ActionList() {
  const actions = useEntities("instant_action");
  const shown = useMemo(() => actions.filter((e) => readInstantAction(e.fields)).sort(byTitle), [actions]);
  const undo = useLastDeleted();
  return (
    <div className="col ia-list">
      <div className="row between">
        <h1 style={{ margin: 0 }}>{INSTANT_TEXTS.title}</h1>
        <button type="button" className="small primary" onClick={() => go("/actions/new")}>{INSTANT_UI.new}</button>
      </div>
      <div className="muted small">{INSTANT_UI.intro}</div>
      <HostCommandsOff />
      {!shown.length ? (
        <div className="empty">
          <div>{INSTANT_TEXTS.none}</div>
          <div className="small">{INSTANT_UI.noneHelp}</div>
        </div>
      ) : (
        <div className="col">{shown.map((e) => <ActionRow key={e.id} e={e} />)}</div>
      )}
      {undo && (
        <div className="undo-bar" role="status">
          <span>{INSTANT_UI.deleted(undo.title)}</span>
          <button type="button" onClick={() => { const d = undo.entity; setLastDeleted(null); void updateEntity(d, { deleted_at: null }); }}>{INSTANT_UI.undo}</button>
        </div>
      )}
    </div>
  );
}

/** An action's recent runs (`GET /instant-actions/:id/runs`), newest first; a run opens to its output. */
function RecentRuns({ id, action }: { id: string; action: InstantAction }) {
  const [runs, setRuns] = useState<InstantRun[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<{ run: InstantRun; output: string | null | undefined } | null>(null);
  const lastAt = action.last_run?.at;
  useEffect(() => {
    const c = engine.client;
    if (!c) return;
    let live = true;
    c.instantRuns(id, 10).then((r) => { if (live) { setRuns(r.runs); setErr(""); } }, (e) => { if (live) setErr(plainError(e)); });
    return () => { live = false; };
  }, [id, lastAt]);
  const show = async (run: InstantRun) => {
    if (open?.run.id === run.id) { setOpen(null); return; }
    const c = engine.client;
    if (!c) return;
    setOpen({ run, output: undefined });
    try {
      const r = await c.instantRunOne(id, run.id, 0);
      setOpen({ run: r.run, output: r.run.output ?? null });
    } catch (e) {
      setOpen({ run, output: null });
      setErr(plainError(e));
    }
  };
  return (
    <section className="col">
      <h2 style={{ margin: 0 }}>{INSTANT_UI.recentRuns}</h2>
      {err && <div className="error small">{err}</div>}
      {runs && !runs.length && <div className="muted small">{INSTANT_UI.noRuns}</div>}
      {runs && runs.length > 0 && (
        <div className="col">
          {runs.map((r) => (
            <div key={r.id} className="col">
              <button type="button" className="item ia-run" aria-expanded={open?.run.id === r.id} onClick={() => void show(r)}>
                <span className="body">
                  <span className="t">{instantLastRunLine({ last_run: { id: r.id, at: r.started_at, state: r.state, exit_code: r.exit_code, ms: r.ms, timed_out: r.timed_out, local: r.local }, timeout_s: action.timeout_s, host: r.host })}</span>
                  <span className="meta"><span>{fmtDateTime(r.started_at)}</span></span>
                </span>
              </button>
              {open?.run.id === r.id && <RunResult run={open.run} timeoutS={action.timeout_s} output={open.output} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ActionPage({ id }: { id: string }) {
  const e = useEntity(id);
  const { hosts } = useInstantHosts(engine.client);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const a = e && !e.deleted_at ? readInstantAction(e.fields) : null;
  if (!e || !a) {
    return (
      <div className="col">
        <h1>{INSTANT_TEXTS.one}</h1>
        <div className="empty">{e === undefined ? INSTANT_UI.loading : INSTANT_UI.gone} <a href="#/actions">{INSTANT_UI.all}</a></div>
      </div>
    );
  }
  const approved = instantApproved(e.fields);
  const os = hostOs(hosts, a.host);
  const takeBack = async () => {
    const c = engine.client;
    if (!c) return;
    setBusy(true);
    setErr("");
    try {
      const { action } = await c.instantUnapprove(e.id);
      await engine.absorb([action]);
    } catch (x) {
      if (isHostCommandsOff(x)) setHostCommands(false);
      setErr(plainError(x));
    } finally { setBusy(false); }
  };
  const remove = () => {
    void softDelete(e);
    setLastDeleted({ entity: e, title: a.title });
    go("/actions");
  };
  return (
    <div className="col ia-page">
      <div className="row between">
        <h1 className={`ia-title tone-${a.color}`} style={{ margin: 0 }}><ActionIcon icon={a.icon} /><span>{a.title}</span></h1>
        <div className="row">
          <button type="button" className="small" onClick={() => go(`/actions/${e.id}/edit`)}>{INSTANT_UI.edit}</button>
          <a href="#/actions" className="small">{INSTANT_UI.all}</a>
        </div>
      </div>
      <HostCommandsOff />
      <div className="card col">
        <dl className="ia-facts">
          <dt>{INSTANT_UI.machine}</dt>
          <dd><a href={`#/hosts/${encodeURIComponent(a.host)}`} className="mono">{a.host}</a>{os ? ` (${OS_NAMES[os] ?? os})` : ""}</dd>
          <dt>{INSTANT_UI.shell}</dt>
          <dd>{instantShellLabel(a.shell, os)}</dd>
          <dt>{INSTANT_UI.timeLimit}</dt>
          <dd>{instantDurationWords(a.timeout_s)}</dd>
          <dt>{INSTANT_UI.lastRun}</dt>
          <dd>{instantLastRunLine(a)}</dd>
        </dl>
        {a.as_root && <div className="small">{instantRootLine(a)}</div>}
        <div className={approved ? "small" : "small warn"}>
          {approved ? INSTANT_UI.approvedOn(a.approved_on, fmtDateTime(a.approved_at)) : INSTANT_UI.notApproved}
          {a.source === "assistant" ? ` ${INSTANT_UI.byAssistant}` : ""}
        </div>
        <pre className="ia-command" aria-label={INSTANT_UI.command}>{a.command}</pre>
        <BeforeItRuns action={a} />
        <div className="row">
          <button type="button" className="primary" onClick={() => openInstantSheet(e.id)} aria-haspopup="dialog">{INSTANT_UI.run}</button>
          {approved && <button type="button" className="small" disabled={busy} onClick={() => void takeBack()} title={INSTANT_UI.takeBackNote}>{INSTANT_UI.takeBack}</button>}
        </div>
        {approved && <div className="muted small">{INSTANT_UI.takeBackNote}</div>}
        {err && <div className="error small" role="alert">{err}</div>}
        <AddToBar id={e.id} />
      </div>
      <RecentRuns id={e.id} action={a} />
      <div className="row">
        <button type="button" className="ghost danger" onClick={remove}>{INSTANT_UI.delete}</button>
      </div>
    </div>
  );
}

/** A field's words under it, tied to it for a screen reader. */
function Problem({ field, text }: { field: InstantDraftField; text?: string }) {
  if (!text) return null;
  return <div id={`ia-${field}-problem`} className="error small" role="alert">{text}</div>;
}

/** The machine picker: the hub's machines, or a name typed in while they cannot be had (offline). */
function MachinePicker({ value, onChange, hosts, error }: { value: string; onChange: (host: string, os?: string) => void; hosts: InstantHost[] | null; error: string }) {
  if (!hosts) {
    return (
      <>
        <input id="ia-host" className="mono" value={value} onChange={(ev) => onChange(ev.target.value)} autoComplete="off" spellCheck={false} />
        <div className="muted small">{error ? INSTANT_UI.machinesFailed(error) : INSTANT_UI.machinesLoading}</div>
      </>
    );
  }
  const known = hosts.some((h) => h.name.toLowerCase() === value.trim().toLowerCase());
  return (
    <>
      <select id="ia-host" value={value} onChange={(ev) => onChange(ev.target.value, hosts.find((h) => h.name === ev.target.value)?.os)}>
        {!value && <option value="">Choose a machine</option>}
        {value && !known && <option value={value}>{INSTANT_UI.notInMachines(value)}</option>}
        {hosts.map((h) => <option key={h.name} value={h.name}>{h.name} ({OS_NAMES[h.os] ?? h.os}{h.local ? ", the hub's own" : ""})</option>)}
      </select>
      {!hosts.length && <div className="muted small">{INSTANT_UI.noMachines}</div>}
    </>
  );
}

/**
 * The editor: title, machine (from the hub's list), the shells that machine's OS offers, the command in monospace, the
 * time limit, a rollback, the icon and the color. Save as draft writes through sync and is never approved (and says
 * first when the change takes an approval away); Slide up to save sends exactly what is shown to the hub's approve
 * route. Both check first by the hub's own rules, in its words.
 */
function ActionEditor({ id, host }: { id?: string; host?: string | null }) {
  const e = useEntity(id);
  const isNew = !id;
  const { hosts, error: hostsError } = useInstantHosts(engine.client, true);
  const [draft, setDraft] = useState<InstantDraft | null>(isNew ? instantDraftFrom(null, host) : null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [newId] = useState(() => uuid());
  // An existing action's fields come from this device's copy once it is read.
  useEffect(() => { if (!isNew && e && !draft) setDraft(instantDraftFrom(e.fields)); }, [e, isNew, draft]);
  // The pre-flight of the command as written (the stored risk is the hub's word on the command as saved).
  const check = usePreflight(draft ? plainLines(draft.command) : undefined, true, 600);

  if (!isNew && e === undefined) return <div className="empty">{INSTANT_UI.loading}</div>;
  if (!isNew && (!e || e.deleted_at)) return <div className="empty">{INSTANT_UI.gone} <a href="#/actions">{INSTANT_UI.all}</a></div>;
  if (!draft) return null;

  const set = (p: Partial<InstantDraft>) => setDraft({ ...draft, ...p });
  const problems = instantDraftProblems(draft, hosts);
  const ok = Object.keys(problems).length === 0;
  // Shown once something is typed in the field, or once Save was tried: an empty new form is not all red at first.
  const shownProblem = (f: InstantDraftField, typed: string) => (tried || typed.trim() ? problems[f] : undefined);
  const machine = hosts?.find((h) => h.name.toLowerCase() === draft.host.trim().toLowerCase());
  const shells = machine ? (machine.shells.length ? machine.shells : instantShellsFor(machine.os)) : (["default", "bash", "python"] as const);
  const approved = !!e && instantApproved(e.fields);
  const clears = approved && instantClearsApproval(e!.fields, instantFieldsOf(draft) as Record<string, unknown>);
  const target = isNew ? newId : id!;
  const describedBy = (f: InstantDraftField) => (problems[f] ? `ia-${f}-problem` : undefined);

  const saveDraft = async () => {
    setTried(true);
    setErr("");
    if (!ok) return;
    const patch = instantDraftPatch(draft, e?.fields);
    if (!patch) { setErr(INSTANT_UI.nothingChanged); return; }
    setBusy(true);
    try {
      if (isNew) await createEntity("instant_action", patch, "personal", newId);
      else await updateEntity(e!, patch);
      go(`/actions/${target}`);
    } catch (x) {
      setErr(plainError(x));
    } finally { setBusy(false); }
  };

  const saveForRunning = async () => {
    const c = engine.client;
    if (!c) { setErr("Not connected to a hub."); return; }
    setErr("");
    try {
      const { action } = await c.instantApprove(target, instantApproveBody(draft, isNew));
      await engine.absorb([action]);
      go(`/actions/${target}`);
    } catch (x) {
      if (isHostCommandsOff(x)) setHostCommands(false);
      setErr(plainError(x));
    }
  };

  const preview = readInstantAction(instantFieldsOf(draft));
  return (
    <div className="col ia-editor">
      <div className="row between">
        <h1 style={{ margin: 0 }}>{isNew ? INSTANT_UI.newTitle : INSTANT_UI.editTitle}</h1>
        <a href={isNew ? "#/actions" : `#/actions/${id}`} className="small">{INSTANT_UI.cancel}</a>
      </div>
      {e?.fields.source === "assistant" && <div className="callout hint small">{INSTANT_TEXTS.assistantWrote}</div>}
      <HostCommandsOff />
      <form className="col" onSubmit={(ev) => { ev.preventDefault(); void saveDraft(); }}>
        <label className="col ia-field">
          <span>{INSTANT_UI.title}</span>
          <input value={draft.title} maxLength={120} onChange={(ev) => set({ title: ev.target.value })} aria-invalid={!!shownProblem("title", draft.title)} aria-describedby={describedBy("title")} />
          <Problem field="title" text={shownProblem("title", draft.title)} />
        </label>
        <div className="col ia-field">
          <label htmlFor="ia-host">{INSTANT_UI.machine}</label>
          <MachinePicker
            value={draft.host}
            hosts={hosts}
            error={hostsError}
            onChange={(h, os) => {
              const offered = os ? instantShellsFor(os) : null;
              // Run as root is offered on Linux and macOS only: a machine without it turns it off.
              set({ host: h, ...(offered && !offered.includes(draft.shell) ? { shell: "default" } : {}), ...(os && !instantRootOffered(os) ? { asRoot: false, sudoItem: "" } : {}) });
            }}
          />
          <Problem field="host" text={shownProblem("host", draft.host)} />
        </div>
        <label className="col ia-field">
          <span>{INSTANT_UI.shell}</span>
          <select value={draft.shell} onChange={(ev) => set({ shell: ev.target.value as InstantDraft["shell"] })} aria-describedby={describedBy("shell")}>
            {shells.map((s) => <option key={s} value={s}>{instantShellLabel(s, machine?.os)}</option>)}
            {!shells.includes(draft.shell) && <option value={draft.shell}>{instantShellLabel(draft.shell, machine?.os)}</option>}
          </select>
          <Problem field="shell" text={problems.shell} />
        </label>
        {(machine ? instantRootOffered(machine.os) : draft.asRoot) && (
          <div className="col ia-field">
            <label className="toggle-row">
              <span>{INSTANT_TEXTS.asRoot}</span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={draft.asRoot}
                // On, it runs Bash when the shell was the default; off, the sudo password item goes too.
                onChange={(ev) => set(ev.target.checked ? { asRoot: true, ...(draft.shell === "default" ? { shell: "bash" } : {}) } : { asRoot: false, sudoItem: "" })}
                aria-describedby={describedBy("asRoot")}
              />
            </label>
            <Problem field="asRoot" text={problems.asRoot} />
            {draft.asRoot && (
              <div className="col ia-field">
                <label htmlFor="ia-sudo-item">{INSTANT_TEXTS.sudoItem}</label>
                <input
                  id="ia-sudo-item"
                  value={draft.sudoItem}
                  maxLength={INSTANT_LIMITS.sudoItem}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  onChange={(ev) => set({ sudoItem: ev.target.value })}
                  aria-invalid={!!problems.sudoItem}
                  aria-describedby={describedBy("sudoItem") ?? "ia-sudo-hint"}
                />
                <div id="ia-sudo-hint" className="muted small">{INSTANT_TEXTS.sudoItemHint}</div>
                <Problem field="sudoItem" text={problems.sudoItem} />
              </div>
            )}
          </div>
        )}
        <label className="col ia-field">
          <span>{INSTANT_UI.command}</span>
          <textarea
            className="mono ia-command-box"
            rows={6}
            value={draft.command}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(ev) => set({ command: plainLines(ev.target.value) })}
            aria-invalid={!!shownProblem("command", draft.command)}
            aria-describedby={describedBy("command") ?? "ia-secrets"}
          />
          <div id="ia-secrets" className="muted small">{INSTANT_UI.secretsNote}</div>
          <Problem field="command" text={shownProblem("command", draft.command)} />
        </label>
        <label className="col ia-field">
          <span>{INSTANT_UI.timeLimit}</span>
          <input type="number" inputMode="numeric" min={5} max={3600} step={1} value={draft.timeout} onChange={(ev) => set({ timeout: ev.target.value })} aria-invalid={!!problems.timeout} aria-describedby={describedBy("timeout")} style={{ maxWidth: 140 }} />
          <div className="muted small">{INSTANT_UI.timeLimitNote}{problems.timeout ? "" : ` (${instantDurationWords(Number(draft.timeout))})`}</div>
          <Problem field="timeout" text={problems.timeout} />
        </label>
        <label className="col ia-field">
          <span>{INSTANT_UI.rollback}</span>
          <textarea className="mono" rows={2} value={draft.rollback} spellCheck={false} onChange={(ev) => set({ rollback: plainLines(ev.target.value) })} aria-describedby={describedBy("rollback")} />
          <div className="muted small">{INSTANT_UI.rollbackNote}</div>
          <Problem field="rollback" text={problems.rollback} />
        </label>
        <fieldset className="ia-field ia-choices">
          <legend>{INSTANT_UI.icon}</legend>
          <div className="row">
            {INSTANT_ICONS.map((i) => (
              <button key={i} type="button" className={`ia-choice${draft.icon === i ? " on" : ""}`} aria-pressed={draft.icon === i} aria-label={INSTANT_ICON_LABELS[i]} title={INSTANT_ICON_LABELS[i]} onClick={() => set({ icon: i })}>
                <ActionIcon icon={i} />
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="ia-field ia-choices">
          <legend>{INSTANT_UI.color}</legend>
          <div className="row">
            {INSTANT_COLORS.map((c) => (
              <button key={c} type="button" className={`ia-choice ia-color tone-${c}${draft.color === c ? " on" : ""}`} aria-pressed={draft.color === c} onClick={() => set({ color: c })}>
                <ActionIcon icon={draft.icon} />
                <span>{INSTANT_COLOR_LABELS[c]}</span>
              </button>
            ))}
          </div>
        </fieldset>
        {clears && <div className="callout hint small" role="note">{INSTANT_UI.clearsApproval}</div>}
        <div className="row">
          <button type="submit" disabled={busy}>{INSTANT_TEXTS.saveDraft}</button>
        </div>
      </form>
      <section className="card col ia-save">
        {preview && <BeforeItRuns action={preview} check={check} />}
        {ok ? (
          <>
            <div className="small">{INSTANT_UI.saveFirst}</div>
            <SlideToRun onRun={saveForRunning} danger={!!check?.destructive} texts={SAVE_SLIDE} />
          </>
        ) : (
          <div className="small muted">{INSTANT_UI.fixFirst}</div>
        )}
      </section>
      {err && <div className="error" role="alert">{err}</div>}
    </div>
  );
}

/** A machine's page: its instant actions, each a press away from its sheet, and a new one for it. */
export function HostInstantActions({ host }: { host: string }) {
  const actions = useEntities("instant_action", (e) => typeof e.fields.host === "string" && e.fields.host.trim().toLowerCase() === host.trim().toLowerCase(), [host]);
  const shown = actions.filter((e) => readInstantAction(e.fields)).sort(byTitle);
  return (
    <section style={{ marginTop: 20 }} className="col">
      <div className="row between">
        <h2 style={{ margin: 0 }}>{INSTANT_UI.hostSection}</h2>
        <a href={`#/actions/new?host=${encodeURIComponent(host)}`} className="small">{INSTANT_UI.newForHost}</a>
      </div>
      {!shown.length && <div className="muted small">{INSTANT_UI.hostNone(host)}</div>}
      {shown.map((e) => <ActionRow key={e.id} e={e} showHost={false} />)}
    </section>
  );
}
