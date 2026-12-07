import { plainError } from "../lib/errors";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type ChatMsg, type ChatSession } from "../sync/db";
import { engine } from "../sync/engine";
import { HubError, readSse, type AiSession, type AiWorking, type PendingAction, type SetupView } from "../sync/api";
import { MODEL_STEP, noModelCard } from "../lib/setupModel";
import { ASSISTANT_INTRO, ASSISTANT_STARTERS, chatPickerLabel, showsStarters, type AssistantStarter } from "../lib/assistantStarters";
import { PROPOSAL_BUTTONS, PROPOSAL_TEXTS, proposalFace, proposalMoving, type ChatMailProposal, type MailProposal, type ProposalButton } from "../lib/mailProposal";
import { openNewMail } from "./Mail";
import { uuid } from "../sync/edits";
import { useEntities } from "../sync/hooks";
import { copyText, patchEntity, refetchAll } from "../sync/memory";
import { Markdown } from "../components/Markdown";
import { go, replace } from "../lib/router";
import { fmtDateTime } from "../lib/time";
import { useDictation } from "../lib/useDictation";
import { DictationNotice } from "../components/DictationNotice";
import { useModules } from "../lib/modules";
import { isWindowsApp } from "../tauri/bridge";
import { enterShortcut, showKeyboardHints } from "../lib/keyboardHints";
import { NO_LOCAL_VOICE, localVoiceAvailable, setSpeakVoiceReplies, speak, speakVoiceReplies, speechSupported, stopSpeaking, useSpeaking } from "../lib/speech";
import { deriveHosts, detectHost, splitPreflight, type LedgerF, type SessionClose } from "../lib/memory";
import type { Entity } from "@everythingapp/shared";
import { currentLedger } from "../lib/ledger";
import { chatBody, chatsGone, thinkFrom } from "../lib/chats";
import { ASSISTANT_DRAFT_KEY } from "../lib/reference";
import { useMediaQuery } from "../lib/useMediaQuery";
import { SlideToRun } from "../components/SlideToRun";
import { INSTANT_TEXTS, instantDurationWords, instantRootLine, instantShellLabel } from "@everythingapp/shared";
import { useEntity } from "../sync/hooks";
import { INSTANT_UI, hostOs, instantCardFace, useInstantHosts } from "../lib/instantActions";
import { AddToBar, BeforeItRuns, SAVE_SLIDE, saveForRunning } from "../components/InstantActionSheet";
import { ActionIcon } from "../components/ScreenIcon";
import { TorrentCard } from "../components/TorrentCard";

type ChatMeta = { reply: string; model: string; backend: string; redactions: number; rules_applied: string[]; procedure_id?: string; mode?: string; actions?: { tool: string; ok: boolean; writes: boolean }[]; pending_action?: PendingAction; images?: string[] };

/** Plain words for what the assistant is doing with a tool. */
export const TOOL_LABELS: Record<string, string> = {
  get_today: "Checking today", get_week: "Checking the week", search: "Searching your notes", list_items: "Looking it up", get_item: "Looking it up",
  reminders_due: "Checking reminders", ops_status: "Checking the homelab", health_summary: "Checking health logs", pet_summary: "Checking on the pet",
  project_summary: "Opening the project", pick_food: "Picking food", pick_game: "Picking a game", create_task: "Adding a task", update_task: "Updating a task",
  schedule_task: "Scheduling", create_reminder: "Setting a reminder", snooze_or_finish_reminder: "Updating a reminder", save_note: "Saving a note",
  capture: "Capturing", log_health: "Logging", log_pet: "Logging for the pet", toggle_checklist_item: "Ticking the checklist", music_idea: "Saving the idea",
  remember: "Remembering", forget: "Forgetting", ledger_update: "Updating the ledger", runbook_note: "Writing fix notes", journal_entry: "Journaling",
  create_item: "Saving", update_item: "Updating", delete_item: "Deleting", procedure: "Updating the procedure", quiz: "Checking the quiz",
  render_snippet: "Filling a snippet", ops_action: "Checking a monitor", sensors: "Reading sensors", project_plan: "Updating the plan",
  calculate: "Calculating", checklist_from_template: "Starting a checklist", draft_in_my_voice: "Drafting in your voice", propose_mail: "Writing a mail for you to send", web_search: "Searching the web",
  read_web_page: "Reading a page", torrent_links: "Looking for the torrent", start_torrent: "Reading the torrent", torrent_status: "Checking downloads", list_hosts: "Listing machines", run_command: "Running a command", approve_command: "Running the approved command",
  wiki_search: "Searching the wiki", wiki_page: "Reading the wiki", library: "Checking your library", food_chosen: "Noting the pick",
  inbox: "Sorting Unsorted Info", record_done: "Recording it", app_status: "Checking the app", sync_now: "Syncing",
  metrics: "Reading your charts", dashboard: "Updating the dashboard", set_injection_day: "Setting the injection day", note_tags: "Tagging the note",
};
const toolLabel = (t: string) => TOOL_LABELS[t] ?? "Working";

async function newSession(id = uuid(), title = "New chat", task_type: ChatSession["task_type"] = "auto"): Promise<ChatSession> {
  const now = new Date().toISOString();
  // Only on this device until the hub has it.
  const s: ChatSession = { id, title, task_type, allow_cloud: false, think: false, messages: [], created_at: now, updated_at: now, on_hub: false };
  await db.sessions.put(s);
  return s;
}

/** Hub session to the local shape the screen renders and caches for offline reading. */
function fromHub(h: AiSession, prev?: ChatSession): ChatSession {
  return {
    id: h.session_id, title: h.title, task_type: (h.task_type as ChatSession["task_type"]) ?? "auto", allow_cloud: prev?.allow_cloud ?? false,
    think: thinkFrom(h, prev),
    created_at: h.created_at, updated_at: h.last_at, on_hub: true,
    messages: h.messages.map((m) => ({ role: m.role, content: m.content, at: m.at ?? h.last_at, ...(m.images?.length ? { images: m.images } : {}), ...(m.actions?.length ? { actions: m.actions } : {}), ...(m.approval ? { approval: m.approval } : {}), ...(m.mail_proposal ? { mail_proposal: m.mail_proposal } : {}), ...(m.instant_action?.id ? { instant_action: { id: m.instant_action.id } } : {}), ...(m.torrent_proposals?.length ? { torrent_proposals: m.torrent_proposals } : {}) })),
  };
}

/** Shrink a picked or pasted image to at most 2000 px on the long side as JPEG, so uploads stay small and text stays readable. */
async function encodeImage(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("canvas unavailable");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.88);
}

/** A chat image from the hub (needs the bearer header, so it is fetched as a blob). */
export function HubImage({ id }: { id: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let u = "";
    let live = true;
    engine.client?.aiImage(id).then((b) => { if (!live) return; u = URL.createObjectURL(b); setUrl(u); }, () => undefined);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [id]);
  return url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="attached" className="chat-image" /></a> : <span className="chip static">image</span>;
}

/**
 * A mail the assistant wrote for the owner to send (since 2026-11-24): From, To and Cc, Subject and the whole text,
 * then Send, Edit and Cancel. Nothing is sent until Send is tapped; Send puts it in the hub's outbox with its 10
 * seconds of Undo (the card says Sending, with Undo), Edit opens New mail on the Mail screen filled with it, Cancel
 * drops it. Once sent, cancelled or opened to edit, the card says so and its buttons go; one the hub no longer keeps
 * (24 hours) says so too.
 */
function MailProposalCard({ p }: { p: ChatMailProposal }) {
  const [view, setView] = useState<MailProposal | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    const c = engine.client;
    if (!c) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const v = await c.mailProposal(p.id);
        if (!live) return;
        setView(v);
        if (proposalMoving(v)) timer = setTimeout(() => void look(), 1000);
      } catch (e) {
        if (!live) return;
        if (e instanceof HubError && e.status === 404) setView(null); else setErr(plainError(e));
      }
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [p.id, looks]);
  const tap = async (b: ProposalButton) => {
    const c = engine.client;
    if (!c) return;
    setBusy(true);
    setErr("");
    try {
      if (b === "edit") {
        openNewMail(await c.mailProposalEdit(p.id));
        go("/mail");
        return;
      }
      setView(await c.mailProposalAct(p.id, b));
      setLooks((n) => n + 1);
    } catch (e) { setErr(plainError(e)); } finally { setBusy(false); }
  };
  if (view === undefined) return <div className="card col mail-proposal small muted">{err || PROPOSAL_TEXTS.title}</div>;
  const face = proposalFace(view, p.state);
  return (
    <div className="card col mail-proposal" role="group" aria-label={PROPOSAL_TEXTS.title}>
      <b>{PROPOSAL_TEXTS.title}</b>
      {face.showMail && view && (
        <>
          <dl className="mailx-compose-head">
            <dt>From</dt><dd>{view.from.name ? `${view.from.name} <${view.from.address}>` : view.from.address}</dd>
            <dt>To</dt><dd>{view.to.join(", ")}</dd>
            {!!view.cc.length && <><dt>Cc</dt><dd>{view.cc.join(", ")}</dd></>}
            {!!view.files.length && <><dt>Files</dt><dd>{view.files.map((f) => f.name).join(", ")}</dd></>}
            <dt>Subject</dt><dd>{view.subject || "(no subject)"}</dd>
          </dl>
          <div className="mailx-compose-text">{view.text}</div>
        </>
      )}
      <div className={face.buttons.length ? "small" : "small muted"} role="status">{face.line}</div>
      {face.error && <div className="error small">{face.error}</div>}
      {face.buttons.length > 0 && (
        <div className="row">
          {face.buttons.map((b, i) => <button key={b} type="button" className={i === 0 ? "primary small" : "small"} disabled={busy} onClick={() => void tap(b)}>{PROPOSAL_BUTTONS[b]}</button>)}
        </div>
      )}
      {err && <div className="error small" role="alert">{err}</div>}
    </div>
  );
}

/**
 * An instant action the assistant wrote (since 2026-12-05, CONTRACT.md AI, Instant actions from the assistant): it can
 * never save one for running, so the card under its reply shows what it wrote (the command, machine, shell and time
 * limit, the pre-flight lines when it is destructive) for the owner to read, and Slide up to save, which sends exactly
 * that to the hub. Once saved it says where to run it from, with Add to bottom bar.
 */
export function InstantActionCard({ id }: { id: string }) {
  const e = useEntity(id);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState("");
  const { hosts } = useInstantHosts(engine.client);
  // Written on the hub a moment ago: ask for it when sync has not brought it yet.
  useEffect(() => {
    if (e !== undefined || missing) return;
    const t = setTimeout(() => { void engine.refetch(id).catch(() => undefined).finally(() => setMissing(true)); }, 400);
    return () => clearTimeout(t);
  }, [e, id, missing]);
  const face = instantCardFace(e === undefined && missing ? null : e);
  if (face.state === "loading" || face.state === "gone") return <div className="card col ia-card small muted" role="status">{face.line}</div>;
  const a = face.action;
  const os = hostOs(hosts, a.host);
  const high = a.risk === "high";
  const save = async () => {
    setErr("");
    try { await saveForRunning(id, a); } catch (x) { setErr(plainError(x)); }
  };
  return (
    <div className={`card col ia-card${high ? " danger" : ""}`} role="group" aria-label={INSTANT_TEXTS.one}>
      {face.state === "draft" && <div className="small">{INSTANT_TEXTS.assistantWrote}</div>}
      <div className={`ia-title tone-${a.color}`}><ActionIcon icon={a.icon} /><b>{a.title}</b></div>
      <pre className="ia-command" aria-label={INSTANT_UI.command}>{a.command}</pre>
      <dl className="ia-facts small">
        <dt>{INSTANT_UI.machine}</dt><dd className="mono">{a.host}</dd>
        <dt>{INSTANT_UI.shell}</dt><dd>{instantShellLabel(a.shell, os)}</dd>
        <dt>{INSTANT_UI.timeLimit}</dt><dd>{instantDurationWords(a.timeout_s)}</dd>
      </dl>
      {a.as_root && <div className="small">{instantRootLine(a)}</div>}
      <BeforeItRuns action={a} />
      {face.state === "draft" ? (
        <SlideToRun onRun={save} danger={high} texts={SAVE_SLIDE} />
      ) : (
        <>
          <div className="small" role="status">{face.line}</div>
          <AddToBar id={id} />
        </>
      )}
      {err && <div className="error small" role="alert">{err}</div>}
    </div>
  );
}

/**
 * A host command waiting for approval, with the pre-flight when it is destructive. Sliding the knob up runs it; there
 * is no Cancel: any other reply typed in the chat skips it (the hub sets the waiting command aside).
 */
function ApprovalCard({ action, busy, onRun }: { action: PendingAction; busy: boolean; onRun: () => void | Promise<unknown> }) {
  return (
    <div className={`card col approval${action.risk === "high" ? " danger" : ""}`} role="group" aria-label="Command waiting for approval">
      <div className="small muted">Waiting for your approval{action.host ? ` on ${action.host}` : ""}{action.purpose ? `: ${action.purpose}` : ""}</div>
      <pre className="command">{action.command}</pre>
      {action.preflight && (
        <div className="callout preflight small">
          <div>{action.preflight.backup}</div>
          <div>{action.preflight.verify}</div>
          <div>{action.preflight.rollback}</div>
        </div>
      )}
      <SlideToRun onRun={onRun} running={busy} danger={action.risk === "high"} />
    </div>
  );
}

/** An assistant reply with every Pre-flight block (a paragraph starting with "Pre-flight") as a callout. */
export function Reply({ text }: { text: string }) {
  const segs = splitPreflight(text);
  if (segs.length === 1 && !segs[0].preflight) return <Markdown text={text} images="link" />;
  return (
    <div className="col">
      {segs.map((s, i) =>
        s.preflight ? (
          <div key={i} className="callout preflight" role="note" aria-label="Pre-flight">
            <Markdown text={s.text} images="link" />
          </div>
        ) : (
          <Markdown key={i} text={s.text} images="link" />
        ),
      )}
    </div>
  );
}

/** An editable string list on the ledger (confirmed, ruled_out), written with PATCH /entities/:id. */
function LedgerLines({ ledger, field, label }: { ledger: Entity; field: "confirmed" | "ruled_out"; label: string }) {
  const items = ((ledger.fields as LedgerF)[field] ?? []) as string[];
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const write = (next: string[]) =>
    patchEntity(ledger, { [field]: next })
      .then(() => setErr(""))
      .catch((e) => setErr(plainError(e)));
  return (
    <div>
      <strong>{label}</strong>
      <ul className="plain ledger-lines">
        {items.map((t, i) => (
          <li key={`${i}:${t}`} className="row between">
            <span className="grow">{t}</span>
            <button className="small ghost" onClick={() => void write(items.filter((_, j) => j !== i))} aria-label={`Remove ${t} from ${label}`}>
              x
            </button>
          </li>
        ))}
      </ul>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          void write([...items, t]).then(() => setText(""));
        }}
      >
        <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Add to ${label.toLowerCase()}`} aria-label={`Add to ${label}`} />
        <button className="small" type="submit" disabled={!text.trim()}>
          Add
        </button>
      </form>
      {err && <div className="error">{err}</div>}
    </div>
  );
}

const OUTCOMES = ["fixed", "abandoned", "parked"] as const;

function CloseDialog({ session, hosts, projects, onClose }: { session: ChatSession; hosts: string[]; projects: Entity[]; onClose: () => void }) {
  const detected = detectHost(session.messages.map((m) => m.content).join("\n"), hosts);
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>("fixed");
  const [note, setNote] = useState("");
  const [host, setHost] = useState(detected ?? "");
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<SessionClose | null>(null);
  const [copied, setCopied] = useState(false);

  const close = async () => {
    if (!engine.client) {
      setErr("Needs the hub.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const body: Parameters<typeof engine.client.sessionClose>[1] = { outcome };
      if (note.trim()) body.note = note.trim();
      if (host.trim()) body.host = host.trim();
      if (project) body.project_id = project;
      const r = await engine.client.sessionClose(session.id, body);
      setResult(r);
      await refetchAll([r.runbook_id, r.journal_id, ...(r.journal_ids ?? []), ...(r.snippet_ids ?? [])]);
    } catch (e) {
      setErr(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const journalIds = result ? [...new Set([result.journal_id, ...(result.journal_ids ?? [])].filter((x): x is string => !!x))] : [];
  return (
    <div className="card col close-dialog" role="dialog" aria-label="Close session">
      <div className="row between">
        <strong>Close session</strong>
        <button className="small ghost" onClick={onClose} aria-label="Dismiss">
          x
        </button>
      </div>
      {!result && (
        <>
          <div className="row">
            <div className="grow">
              <label htmlFor="cl-outcome">Outcome</label>
              <select id="cl-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as (typeof OUTCOMES)[number])}>
                {OUTCOMES.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </div>
            <div className="grow">
              <label htmlFor="cl-host">Host{detected ? " (detected)" : ""}</label>
              <input id="cl-host" list="cl-hosts" value={host} onChange={(e) => setHost(e.target.value)} placeholder="optional" className="mono" autoCapitalize="off" />
              <datalist id="cl-hosts">
                {hosts.map((h) => (
                  <option key={h} value={h} />
                ))}
              </datalist>
            </div>
          </div>
          <div>
            <label htmlFor="cl-project">Project</label>
            <select id="cl-project" value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">none</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {String(p.fields.name)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="cl-note">Note</label>
            <textarea id="cl-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" />
          </div>
          {err && <div className="error">{err}</div>}
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => void close()}>
              {busy ? "Closing" : "Close session"}
            </button>
            <button className="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
          </div>
          <div className="muted small">Writes what broke and how it was fixed into the machine's fix notes, logs each change, and closes the troubleshooting log.</div>
        </>
      )}
      {result && (
        <div className="col small">
          <div className="row between">
            <strong>Summary</strong>
            <button
              className="small ghost"
              onClick={() =>
                copyText(result.summary).then((ok) => {
                  setCopied(ok);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              {copied ? "copied" : "Copy"}
            </button>
          </div>
          <Markdown text={result.summary} images="link" />
          <div className="row">
            {result.runbook_id && (
              <a href={`#/hosts/${encodeURIComponent(host || detected || "")}?runbook=${encodeURIComponent(result.runbook_id)}`} className="chip static">
                runbook
              </a>
            )}
            {journalIds.map((jid, i) => (
              <a key={jid} href={`#/journal?focus=${encodeURIComponent(jid)}`} className="chip static">
                journal {journalIds.length > 1 ? i + 1 : ""}
              </a>
            ))}
            {(result.snippet_ids ?? []).map((sid, i) => (
              <a key={sid} href={`#/snippets/${encodeURIComponent(sid)}`} className="chip static">
                snippet {result.snippet_ids.length > 1 ? i + 1 : ""}
              </a>
            ))}
            {result.resume_card_written && <span className="muted">resume card written</span>}
          </div>
          <div>
            <button className="small" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** "the 1 chat" or "all 5 chats", for the erase-all wording. */
const chatCount = (n: number) => (n === 1 ? "the 1 chat" : `all ${n} chats`);

/** Chats this window is waiting on a reply for. Module level, so it survives leaving the screen and coming back. */
const inFlight = new Set<string>();

/** A small dropdown built on <details>; it closes when you click outside it. */
function Dropdown({ label, title, className, children }: { label: string; title?: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  return (
    <details ref={ref} className={className ? `dropdown ${className}` : "dropdown"}>
      <summary className="small" title={title}>{label}</summary>
      {/* A chat picked from the list is a link: it closes the menu as a button does. */}
      <div className="dropdown-pop" onClick={(e) => { if ((e.target as HTMLElement).closest("button, a")) ref.current!.open = false; }}>{children}</div>
    </details>
  );
}

/**
 * Shown from the moment a message is sent until the reply is stored, so a slow model or a long tool call never looks
 * like nothing is happening. The seconds keep counting even while the hub sends nothing.
 */
function Working({ status, since }: { status: string; since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="working">
      <span className="spinner" aria-hidden="true" />
      <span>
        <span role="status">{status}</span>
        <span aria-hidden="true">, {Math.max(0, Math.round((now - since) / 1000))} s</span>
      </span>
    </div>
  );
}

export function Assistant({ id }: { id?: string }) {
  // From this width the chats are a list beside the open one (styles.css `.assistant.with-chats`).
  const wide = useMediaQuery("(min-width: 1300px)");
  const loaded = useLiveQuery(() => db.sessions.orderBy("updated_at").reverse().toArray(), []);
  const sessions = loaded ?? [];
  const session = sessions.find((s) => s.id === id);
  const [input, setInput] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [busySince, setBusySince] = useState(0);
  /** A reply the hub is working on that this screen is not streaming (another device, or started before leaving the screen). */
  const [remote, setRemote] = useState<AiWorking | null>(null);
  const [partial, setPartial] = useState("");
  const [err, setErr] = useState("");
  const [toolStatus, setToolStatus] = useState("");
  const [cloudAvailable, setCloudAvailable] = useState(false);
  const [imagesOk, setImagesOk] = useState(true);
  const [pending, setPending] = useState<PendingAction | null>(null);
  /** An instant action the reply being written saved (the stream's `instant_action` event): its card shows at once. */
  const [liveInstant, setLiveInstant] = useState<string | null>(null);
  /** Torrents the reply being written showed (the stream's `torrent_proposal` events): their cards show at once. */
  const [liveTorrents, setLiveTorrents] = useState<string[]>([]);
  const abort = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  /** Set when dictation put words in the box, so the reply to that message is read aloud. */
  const voiceTurn = useRef(false);
  const dictation = useDictation((t) => { voiceTurn.current = true; setInput((cur) => (cur.trim() ? `${cur.trimEnd()} ${t}` : t)); }, isWindowsApp);
  const { on } = useModules();
  const talkOk = dictation.supported && on("voice");
  // Answers are read only with a voice that runs on this device; online voices would send the text away.
  const [localVoice, setLocalVoice] = useState(true);
  useEffect(() => { void localVoiceAvailable().then(setLocalVoice); }, []);
  const speaking = useSpeaking();
  const [speakReplies, setSpeakReplies] = useState(speakVoiceReplies);
  useEffect(() => () => stopSpeaking(), []);
  // The hub reads the shared start of every chat into the model's cache while the owner types (it skips it when warm).
  useEffect(() => { engine.client?.warmAssistant().catch(() => {}); }, [engine.client]);
  useEffect(() => {
    if (!engine.client) return;
    engine.client.health().then((h) => { setCloudAvailable(h.ai?.cloud === true); setImagesOk(h.ai?.images !== false); }, () => setCloudAvailable(false));
  }, [engine.client]);
  // No model chosen in setup (the step was skipped), or the chosen one not downloaded: a card that leads to setup's
  // model step, instead of a chat that only fails. Asked again after a reply fails.
  const [modelView, setModelView] = useState<SetupView | null>(null);
  const checkModel = () => { engine.client?.setup().then(setModelView, () => setModelView(null)); };
  useEffect(checkModel, [engine.client]);
  const modelCard = noModelCard(modelView);
  const ledgers = useEntities("ledger", (e) => e.fields.session_id === id, [id]);
  const runbooks = useEntities("runbook");
  const journal = useEntities("journal");
  const snippets = useEntities("snippet");
  const hostFacts = useEntities("fact", (e) => /^host:/.test(String(e.fields.key ?? "")));
  const hostNames = useMemo(() => deriveHosts([...runbooks, ...journal, ...snippets, ...hostFacts]).map((h) => h.host), [runbooks, journal, snippets, hostFacts]);
  const projects = useEntities("project", (e) => e.fields.status === "active");
  const [closing, setClosing] = useState(false);

  /** Pull the chat list from the hub; chats started on other devices appear here too. */
  const syncList = async () => {
    if (!engine.client) return;
    try {
      const { sessions: remote } = await engine.client.aiSessions();
      const ids = new Set(remote.map((r) => r.session_id));
      await db.transaction("rw", db.sessions, async () => {
        for (const r of remote) {
          const local = await db.sessions.get(r.session_id);
          const think = thinkFrom(r, local);
          if (!local) await db.sessions.put({ id: r.session_id, title: r.title, task_type: "auto", allow_cloud: false, think, messages: [], created_at: r.created_at, updated_at: r.last_at, on_hub: true });
          else if (local.updated_at < r.last_at || local.title !== r.title) await db.sessions.update(r.session_id, { title: r.title, updated_at: r.last_at, on_hub: true, think });
          else if (!local.on_hub || (local.think ?? false) !== think) await db.sessions.update(r.session_id, { on_hub: true, think });
        }
        // A chat deleted on another device goes here too. One the hub never had stays, with what was typed in it.
        await db.sessions.bulkDelete(chatsGone(await db.sessions.toArray(), ids, inFlight));
      });
    } catch { /* offline: keep the cached list */ }
  };

  /** Load one chat from the hub (the source of truth) into the local cache. */
  const load = async (sid: string) => {
    if (!engine.client) return;
    const local = await db.sessions.get(sid);
    if (local && !local.messages.length && local.task_type === "auto" && Date.now() - Date.parse(local.created_at) < 86_400_000 && local.created_at === local.updated_at) return; // a new chat the hub has not seen yet
    try {
      const h = await engine.client.aiSession(sid);
      const prev = await db.sessions.get(sid);
      await db.sessions.put(fromHub(h, prev));
      setPending(h.pending_action);
      setRemote(h.working ?? null);
    } catch { setPending(null); }
  };

  // While another device's reply is in progress, re-read the chat until it lands.
  useEffect(() => {
    if (!remote || !id) return;
    const t = setInterval(() => void load(id), 2500);
    return () => clearInterval(t);
  }, [remote, id]);
  useEffect(() => { setRemote(null); }, [id]);

  useEffect(() => { void syncList(); const f = () => void syncList(); window.addEventListener("focus", f); return () => window.removeEventListener("focus", f); }, [engine.client]);
  // The newest conversation, not a capture's filing thread: a question typed there would join that capture.
  const latest = sessions.find((s) => !s.id.startsWith("capture-"));
  // Assistant alone opens the newest chat in its place, so Back leaves the Assistant instead of coming back here.
  useEffect(() => {
    if (id || !loaded) return;
    if (latest) replace(`/assistant/${latest.id}`);
    else void create(true);
  }, [id, latest?.id, !!loaded]);
  useEffect(() => { setClosing(false); setPending(null); setImages([]); if (id) void load(id); }, [id]);
  // A chat another screen opened with its first message typed in (Reference's Ask about this page): the text waits in
  // the box for the question to be finished, and is used once.
  useEffect(() => {
    if (!id) return;
    try {
      const raw = sessionStorage.getItem(ASSISTANT_DRAFT_KEY);
      const d = raw ? (JSON.parse(raw) as { session?: string; text?: string }) : null;
      if (!d || d.session !== id || typeof d.text !== "string") return;
      sessionStorage.removeItem(ASSISTANT_DRAFT_KEY);
      setInput(d.text);
    } catch { /* storage unavailable, as in a private window */ }
  }, [id]);

  const create = async (instead = false) => {
    const s = await newSession();
    (instead ? replace : go)(`/assistant/${s.id}`);
  };

  const patch = async (p: Partial<ChatSession>) => {
    if (!session) return;
    await db.sessions.update(session.id, { ...p, updated_at: new Date().toISOString() });
  };

  /**
   * Think harder for this chat. A chat the hub has gets it at once, so another device opening it shows the same; a new
   * one takes it with its first message. Either way each turn carries it, so a failed switch here is not lost.
   */
  const setThink = async (on: boolean) => {
    if (!session) return;
    await db.sessions.update(session.id, { think: on });
    if (session.on_hub) await engine.client?.setAiSessionThink(session.id, on).catch(() => { /* sent with the next message */ });
  };

  const addFiles = async (files: FileList | File[]) => {
    const picked = [...files].filter((f) => f.type.startsWith("image/")).slice(0, 4 - images.length);
    try {
      const encoded = await Promise.all(picked.map(encodeImage));
      setImages((cur) => [...cur, ...encoded].slice(0, 4));
    } catch (e) { setErr(`Could not read the image: ${plainError(e)}`); }
  };

  /** One streamed turn: a message (with images) or an approval. The hub stores both sides. */
  const run = async (body: Record<string, unknown>, optimistic?: ChatMsg, spoken = false) => {
    if (!session || busy) return;
    if (!engine.client) { setErr("Hub not configured."); return; }
    setErr("");
    setBusy(true);
    setBusySince(Date.now());
    setRemote(null);
    inFlight.add(session.id);
    setPending(null);
    setLiveInstant(null);
    setLiveTorrents([]);
    if (optimistic) {
      await db.sessions.update(session.id, { messages: [...session.messages, optimistic], title: session.messages.length ? session.title : optimistic.content.slice(0, 60) || "Image", updated_at: optimistic.at });
    }
    const ac = new AbortController();
    abort.current = ac;
    let meta: ChatMeta | null = null;
    let streamed = "";
    const full = chatBody(session, body);
    try {
      try {
        const res = await engine.client.sse("/ai/chat/stream", { method: "POST", body: full, signal: ac.signal });
        await readSse(res, (ev) => {
          if (ev.event === "token") {
            let tok = ev.data;
            try {
              const j = JSON.parse(ev.data);
              tok = typeof j === "string" ? j : (j.token ?? j.text ?? j.delta ?? "");
            } catch {
              /* raw token */
            }
            streamed += tok;
            setPartial(streamed);
          } else if (ev.event === "tool") {
            try {
              const a = JSON.parse(ev.data) as { tool: string; ok: boolean };
              setToolStatus(toolLabel(a.tool) + (a.ok ? "" : " (failed)"));
            } catch { /* ignore */ }
          } else if (ev.event === "status") {
            try { setToolStatus((JSON.parse(ev.data) as { text: string }).text); } catch { /* ignore */ }
          } else if (ev.event === "approval") {
            try { setPending((JSON.parse(ev.data) as { action: PendingAction }).action); } catch { /* ignore */ }
          } else if (ev.event === "instant_action") {
            try { const id = (JSON.parse(ev.data) as { id?: unknown }).id; if (typeof id === "string" && id) setLiveInstant(id); } catch { /* ignore */ }
          } else if (ev.event === "torrent_proposal") {
            try { const id = (JSON.parse(ev.data) as { id?: unknown }).id; if (typeof id === "string" && id) setLiveTorrents((l) => (l.includes(id) ? l : [...l, id])); } catch { /* ignore */ }
          } else if (ev.event === "done") {
            meta = JSON.parse(ev.data) as ChatMeta;
          } else if (ev.event === "error") {
            let msg = ev.data;
            try { msg = (JSON.parse(ev.data) as { error?: string }).error ?? msg; } catch { /* raw */ }
            throw new Error(msg);
          }
        });
        if (!meta) throw new Error("stream ended without done");
      } catch (e) {
        if (ac.signal.aborted) throw e;
        if (!(e instanceof Error) || !/stream ended|sse \d|Failed to fetch|network/i.test(e.message)) throw e;
        // The connection dropped. If the hub already has this turn it is still answering (or has answered), so do not
        // send it twice: load() shows the reply, or the working indicator until it lands.
        const h = await engine.client.aiSession(session.id).catch(() => null);
        if (!h || h.messages.length <= session.messages.length) meta = await engine.client.chat(full) as ChatMeta;
      }
      const m = meta as ChatMeta | null;
      if (m?.pending_action) setPending(m.pending_action);
      inFlight.delete(session.id);
      await load(session.id);
      // A dictated message gets its answer spoken: the user's turn and the reply follow the messages shown before.
      const reply = m?.reply || streamed;
      if (spoken && speakReplies && reply) speak(`${session.id}:${session.messages.length + 1}`, reply);
      if (m?.procedure_id) await refetchAll([m.procedure_id]);
    } catch (e) {
      setErr(plainError(e));
      checkModel();
      void load(session.id);
    } finally {
      setPartial("");
      setToolStatus("");
      setLiveInstant(null);
      setLiveTorrents([]);
      setBusy(false);
      inFlight.delete(session.id);
      abort.current = null;
    }
  };

  const send = async (typed = input) => {
    const text = typed.trim();
    if (!session || (!text && !images.length) || busy) return;
    if (dictation.listening) dictation.stop();
    const spoken = voiceTurn.current;
    voiceTurn.current = false;
    const imgs = images;
    setInput("");
    setImages([]);
    // A command waiting for approval goes with it (run clears `pending` first): a typed reply that is not a plain yes
    // is how it is skipped, and the hub sets it aside; a yes runs it there. The reply's turn shows whatever waits next.
    await run({ message: text, ...(imgs.length ? { images: imgs } : {}) }, { role: "user", content: text, at: new Date().toISOString() }, spoken);
  };

  // A starter that asks goes at once, as if typed and sent; Add a task waits in the box, the cursor after it.
  const startWith = (s: AssistantStarter) => {
    if (s.sends) { void send(s.prompt); return; }
    setInput(s.prompt);
    requestAnimationFrame(() => { const box = boxRef.current; if (box) { box.focus(); box.setSelectionRange(s.prompt.length, s.prompt.length); } });
  };

  const approve = (a: PendingAction) => run({ approve_action_id: a.id }, { role: "user", content: "Yes, run it.", at: new Date().toISOString(), approval: { action_id: a.id, host: a.host, command: a.command, status: "running" } });

  // A chat can have several ledgers (one closes when it worked, a new one opens if it breaks again): the open one, else
  // the newest. The first by id could be a closed one, and edits to it missed the ledger the hub was using.
  const ledgerEntity = currentLedger(ledgers);
  const ledger = ledgerEntity?.fields as LedgerF | undefined;
  const showLedger = !!ledgerEntity || session?.task_type === "troubleshoot";

  const talks = sessions.filter((s) => !s.id.startsWith("capture-"));
  const filings = sessions.filter((s) => s.id.startsWith("capture-"));
  const eraseAll = (
    <details className="submenu">
      <summary>Erase all chats</summary>
      <button
        className="small danger"
        disabled={busy}
        onClick={() => {
          if (!confirm(`Erase ${chatCount(sessions.length)} on every device, with their images, command output and troubleshooting ledgers? Saved facts, runbooks and journal stay. This cannot be undone.`)) return;
          void (async () => {
            try {
              await engine.client?.wipeAiSessions();
              await db.sessions.clear();
              replace("/assistant");
            } catch (e) { setErr(plainError(e)); }
          })();
        }}
      >
        Erase {chatCount(sessions.length)}
      </button>
    </details>
  );

  return (
    <div className={`assistant${wide ? " with-chats" : ""}${showLedger ? " with-ledger" : ""}`}>
      {/* A wide window keeps the chats in sight beside the one that is open, instead of behind a menu. */}
      {wide && (
        <nav className="chats-side" aria-label="Chats">
          <button className="small" onClick={() => void create()} disabled={busy}>New chat</button>
          {talks.map((s) => (
            <a key={s.id} href={`#/assistant/${s.id}`} className={s.id === id ? "on" : ""} aria-current={s.id === id ? "page" : undefined} title={s.title}>{s.title}</a>
          ))}
          {filings.length > 0 && <h3>Captures</h3>}
          {filings.map((s) => (
            <a key={s.id} href={`#/assistant/${s.id}`} className={s.id === id ? "on" : ""} aria-current={s.id === id ? "page" : undefined} title={s.title}>{s.title.replace(/^Capture: /, "")}</a>
          ))}
          {!sessions.length && <span className="muted small">No chats yet.</span>}
        </nav>
      )}
      <div className="chat-main">
        <div className="row between" style={{ marginBottom: 10 }}>
          <div className="row">
            {/* A narrower window: one menu named after the open chat holds New chat and every chat, as the list beside a
                wide window does. A chat list and a New chat button side by side both read "New chat" in a new chat. */}
            {!wide && (
              <Dropdown label={chatPickerLabel(session?.title)} title={session?.title} className="chat-picker">
                <button className="small primary" onClick={() => void create()} disabled={busy}>New chat</button>
                {/* Conversations first; each capture's filing chat under its own heading, so they do not crowd them out. */}
                {talks.map((s) => (
                  <a key={s.id} href={`#/assistant/${s.id}`} className={s.id === id ? "on" : ""} aria-current={s.id === id ? "page" : undefined} title={s.title}>{s.title}</a>
                ))}
                {filings.length > 0 && <h3>Captures</h3>}
                {filings.map((s) => (
                  <a key={s.id} href={`#/assistant/${s.id}`} className={s.id === id ? "on" : ""} aria-current={s.id === id ? "page" : undefined} title={s.title}>{s.title.replace(/^Capture: /, "")}</a>
                ))}
                {sessions.length > 0 && <hr />}
                {sessions.length > 0 && eraseAll}
              </Dropdown>
            )}
            {/* Erasing every chat sits two menus deep and asks again, well away from erasing the open one. */}
            {wide && sessions.length > 0 && <Dropdown label="All chats">{eraseAll}</Dropdown>}
          </div>
          {session && (
            <div className="row">
              {cloudAvailable && (
                <label className="small" style={{ margin: 0 }} title="Sends this chat to Claude in the cloud, with private details removed. Work items are never sent.">
                  <input type="checkbox" checked={session.allow_cloud} onChange={(e) => patch({ allow_cloud: e.target.checked })} /> use Claude
                </label>
              )}
              {/* Fix notes, the change journal and snippets are the Homelab module's: with it off, nothing to wrap up into. */}
              {on("homelab") && session.messages.length > 0 && !closing && (
                <button className="small" onClick={() => setClosing(true)} title="Write fix notes, the change log and snippets from this chat">
                  Wrap up
                </button>
              )}
              <Dropdown label="This chat">
                <button
                  className="small danger"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm(`Erase "${session.title}" on every device? This cannot be undone.`)) return;
                    void (async () => {
                      try { if (session.messages.length) await engine.client?.deleteAiSession(session.id); } catch { /* not on the hub yet */ }
                      await db.sessions.delete(session.id);
                      replace("/assistant");
                    })();
                  }}
                >
                  Erase this chat
                </button>
              </Dropdown>
            </div>
          )}
        </div>
        {modelCard && (
          <div className="card col" role="status" style={{ marginBottom: 10 }}>
            <strong>{modelCard.title}</strong>
            <div className="small">{modelCard.text}</div>
            <div><button type="button" className="primary small" onClick={() => go(MODEL_STEP)}>{modelCard.button}</button></div>
          </div>
        )}
        {!session && (
          <div className="empty">
            No chat. <button onClick={() => void create()}>New chat</button>
          </div>
        )}
        {session && closing && on("homelab") && <CloseDialog session={session} hosts={hostNames} projects={projects} onClose={() => setClosing(false)} />}
        {session && (
          <div className="chat">
            {session.messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                {m.role === "assistant" ? <Reply text={m.content} /> : m.content ? <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div> : null}
                {m.images?.length ? <div className="row wrap">{m.images.map((im) => <HubImage key={im} id={im} />)}</div> : null}
                {m.approval && (
                  <div className="meta">
                    {m.role === "user" ? "Approved" : "Proposed"} on {m.approval.host}: <code>{m.approval.command}</code>
                    {m.approval.status && m.approval.status !== "pending" ? ` (${m.approval.status}${m.approval.exit_code != null ? `, exit ${m.approval.exit_code}` : ""})` : ""}
                  </div>
                )}
                {m.role === "assistant" && m.mail_proposal && <MailProposalCard p={m.mail_proposal} />}
                {m.role === "assistant" && m.instant_action?.id && <InstantActionCard id={m.instant_action.id} />}
                {m.role === "assistant" && m.torrent_proposals?.map((t) => <TorrentCard key={t.id} p={t} />)}
                {m.procedure_id && (
                  <div style={{ marginTop: 8 }}>
                    <button className="small primary" onClick={() => go(`/procedures/${encodeURIComponent(m.procedure_id!)}`)}>
                      Run as procedure
                    </button>
                  </div>
                )}
                <div className="meta">
                  {m.role === "assistant" && m.content && speechSupported && localVoice && (
                    <button
                      type="button"
                      className="small ghost"
                      style={{ marginRight: 6 }}
                      onClick={() => (speaking === `${session.id}:${i}` ? stopSpeaking() : speak(`${session.id}:${i}`, m.content))}
                      aria-pressed={speaking === `${session.id}:${i}`}
                    >
                      {speaking === `${session.id}:${i}` ? "Stop reading" : "Read aloud"}
                    </button>
                  )}
                  {fmtDateTime(m.at)}
                  {m.role === "assistant" && m.model ? ` ${m.backend ?? ""} ${m.model}` : ""}
                  {m.rules_applied?.length ? ` rules ${m.rules_applied.join(", ")}` : ""}
                </div>
                {m.actions?.some((a) => a.writes) && (
                  <div className="meta">{m.actions.filter((a) => a.writes).map((a) => toolLabel(a.tool) + (a.ok ? "" : " failed")).join(", ")}</div>
                )}
              </div>
            ))}
            {(partial || liveInstant || liveTorrents.length > 0) && (
              <div className="msg assistant">
                {partial && <Reply text={partial} />}
                {liveInstant && <InstantActionCard id={liveInstant} />}
                {liveTorrents.map((id) => <TorrentCard key={id} p={{ id }} />)}
              </div>
            )}
            {busy && <Working status={toolStatus || (partial ? "Writing" : "Thinking")} since={busySince} />}
            {!busy && remote && <Working status={remote.status || (remote.tool ? toolLabel(remote.tool) : "Thinking")} since={Date.parse(remote.since)} />}
            {pending && !busy && <ApprovalCard key={pending.id} action={pending} busy={busy} onRun={() => approve(pending)} />}
            {err && <div className="error">{err}</div>}
            {images.length > 0 && (
              <div className="row wrap">
                {images.map((src, i) => (
                  <span key={i} className="thumb">
                    <img src={src} alt={`attachment ${i + 1}`} className="chat-image" />
                    <button className="small ghost" onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))} aria-label={`Remove image ${i + 1}`}>x</button>
                  </span>
                ))}
              </div>
            )}
            {/* As in the ChatGPT and Claude apps: in a new chat, one line on what it can do and four questions right
                above the box, so a first message is one tap away. */}
            {showsStarters(session, { busy, working: !!remote, noModel: !!modelCard }) && (
              <div className="starters">
                <p className="muted small">{ASSISTANT_INTRO}</p>
                <div className="starter-grid">
                  {ASSISTANT_STARTERS.map((s) => (
                    <button key={s.label} type="button" className="starter" onClick={() => startWith(s)} title={s.sends ? "Sends it" : "Puts it in the message box"}>
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {/* The text box and its buttons share a row; notes go on their own lines under it, full width, so a long one
                never widens the button column and squeezes the box. */}
            <form
              className="col chat-compose"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files); }}
            >
              <div className="row top chat-compose-row">
                <textarea
                  ref={boxRef}
                  className="grow"
                  rows={3}
                  value={dictation.listening && dictation.interim ? `${input}${input ? " " : ""}${dictation.interim}` : input}
                  onChange={(e) => setInput(e.target.value)}
                  onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); void addFiles(files); } }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={dictation.listening ? "Listening. Tap Stop when you are done." : showKeyboardHints() ? `Message. ${enterShortcut()} sends. Paste or drop a screenshot to attach it.` : "Message"}
                  aria-label="Message"
                />
                <div className="col">
                  <button className="primary" type="submit" disabled={busy || !!remote || (!input.trim() && !images.length)} aria-busy={busy || !!remote}>
                    {busy || remote ? <><span className="spinner" aria-hidden="true" /> Working</> : "Send"}
                  </button>
                  {imagesOk && (
                    <>
                      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
                      <button type="button" className="small" onClick={() => fileRef.current?.click()} disabled={images.length >= 4} aria-label="Attach image">
                        Image
                      </button>
                      <button type="button" className="small" onClick={() => { sessionStorage.removeItem("ea.imageRef"); window.location.hash = "/images"; }} aria-label="Create image">Create image</button>
                    </>
                  )}
                  {talkOk && (
                    <button type="button" className={`small${dictation.listening ? " danger" : ""}`} onClick={() => { if (dictation.listening) dictation.stop(); else { stopSpeaking(); dictation.start(); } }} aria-pressed={dictation.listening}>
                      {dictation.listening ? "Stop" : "Talk"}
                    </button>
                  )}
                  {talkOk && speechSupported && localVoice && (
                    <label className="small" style={{ margin: 0 }} title="When you talk to it, the answer is read out">
                      <input type="checkbox" checked={speakReplies} onChange={(e) => { setSpeakReplies(e.target.checked); setSpeakVoiceReplies(e.target.checked); if (!e.target.checked) stopSpeaking(); }} /> speak answers
                    </label>
                  )}
                  <label className="small" style={{ margin: 0 }} title="Slower, more careful answers in this chat.">
                    <input type="checkbox" checked={session.think === true} onChange={(e) => void setThink(e.target.checked)} /> think harder
                  </label>
                  {busy && (
                    <button type="button" className="small" onClick={() => abort.current?.abort()}>
                      Stop
                    </button>
                  )}
                </div>
              </div>
              {talkOk && speechSupported && !localVoice && <span className="small muted">{NO_LOCAL_VOICE}</span>}
              {dictation.error && <span className="small error">{dictation.error}</span>}
              <DictationNotice d={dictation} />
            </form>
          </div>
        )}
      </div>
      {showLedger && (
        <aside className="side card">
          <h3>Ledger</h3>
          {!ledger && <div className="muted small">No ledger yet. The hub writes one when this chat turns into troubleshooting.</div>}
          {ledger && ledgerEntity && (
            <div className="small col">
              {ledger.topic && <div>{ledger.topic}</div>}
              {ledger.open === false && <span className="chip static">closed</span>}
              <div>
                <strong>Tried</strong>
                <ul style={{ paddingLeft: 16, margin: "2px 0" }}>
                  {(ledger.tried ?? []).map((t, i) => (
                    <li key={i}>
                      {t.what}: {t.result}
                    </li>
                  ))}
                </ul>
              </div>
              <LedgerLines ledger={ledgerEntity} field="ruled_out" label="Ruled out" />
              <LedgerLines ledger={ledgerEntity} field="confirmed" label="Confirmed" />
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
