import { personalBackend, personalBackends } from "../profile.js";
import { applyStyle, classifyCapture, instantApproved, nowIso, redact, TORRENT_TEXTS } from "@everythingapp/shared";
import type { Torrents } from "../torrents.js";
import type { Entity } from "@everythingapp/shared";
import type { Config } from "../config.js";
import type { DB } from "../db.js";
import { Store, StoreError } from "../store.js";
import { buildBackends, cloudScrubber, fastestFirst, getBackendOverride, GaveWayError, withPriority, withThinking, type AiMessage, type Backend, type BackendSet, type Usage } from "./backends.js";
import { buildSystemPrompt, CLASSIFY_SYSTEM, loadMemory, turnContext, type Memory } from "./prompt.js";
import { appendPending, openLedger, recordFailure } from "./ledger.js";
import { insertPreflight, recordPlanned } from "../preflight.js";
import { hostsIn, knownHosts } from "../memory.js";
import { countNumberedSteps, createProcedure, splitSteps } from "../procedures.js";
import path from "node:path";
import crypto from "node:crypto";
import { harvestSnippets, saysWorked } from "./harvest.js";
import { availableTools, cloudSecrets, filingCheck, runTool, toolGuide, toolSpecs, type ApiCall, type DevicePhoto, type PendingApproval, type ToolContext, type TurnState } from "./tools.js";
import { Sessions, type StoredMessage, type TouchedItem } from "./sessions.js";
import { recordImage } from "../gallery.js";
import { ImageStore } from "./images.js";
import { AFFIRMATION, HostActions } from "./hosts.js";
import type { ModuleCheck } from "../modules.js";
import { contextFloor, estimateTokens, fallbackSummary, fitToolResults, planWindow, REPLY_RESERVE, SUMMARY_SYSTEM, summaryPrompt, TOOL_RESULT_ROOM, trimMiddle } from "./history.js";
import { knownPatternProblem } from "./rule-guard.js";
import { errCode, logHost } from "../logsafe.js";
import { webPrivate } from "./web.js";
import { gpuBusyNow, onThisMachine } from "../gpu.js";

export interface ChatInput {
  session_id: string;
  /** Whole history from the client (older clients and internal callers). */
  messages?: AiMessage[];
  /** One new user turn; the hub holds the history. */
  message?: string;
  /** With `messages`: what the stored chat keeps as the last user turn (the filer keeps the capture, not its filing prompt). */
  store_as?: string;
  /** Base64 images attached to `message`. */
  images?: string[];
  /** Approve the host command this session is waiting on, then continue. */
  approve_action_id?: string;
  task_type?: "auto" | "general" | "troubleshoot" | "draft" | "classify" | "plan";
  space?: "personal" | "work";
  allow_cloud?: boolean;
  allow_work?: boolean;
  /** What the sending device can do: `photos` when the iPhone app may read its photo library. */
  device?: { photos?: boolean };
  /**
   * The chat's Think harder switch: true has a local model reason before it answers this turn; false or absent leaves
   * the hub's default (EA_OLLAMA_THINK). Sent with every turn by the apps and kept with the chat; the Watch never sends it.
   */
  think?: boolean;
  /** Hub-internal: no web tools and no web instructions this turn, whatever the Web lookups module says (capture
   * filing: a private diary line must never become a search query or a page fetch). */
  no_web?: boolean;
  /** Hub-internal: capture filing. Besides no web, none of the Machines module's tools (host commands, monitors, Ops): text in a
   * capture (a shared page, a dictated line) must never make the hub reach an address or run a command. The offline
   * reference's tools are left out too: they are for chats. */
  filing?: boolean;
}

type Mode = "general" | "troubleshoot" | "draft" | "classify" | "plan";

export interface ChatOutput {
  reply: string;
  model: string;
  backend: "ollama" | "anthropic" | "adapter" | "openai";
  redactions: number;
  rules_applied: string[];
  session_id?: string;
  /** What the hub decided this turn was (auto mode). */
  mode?: Mode;
  ledger_id?: string;
  /** Module 5: set when a troubleshoot or plan reply held three or more numbered steps and became a procedure. */
  procedure_id?: string;
  /** Tools the assistant called for this reply, in order. */
  actions?: ToolAction[];
  /** A host command that waits for the owner's approval. */
  pending_action?: PendingApproval;
  /** Image ids stored with the user turn. */
  images?: string[];
  /** Image ids a tool made for this reply (generate_image), also stored on the assistant turn. */
  reply_images?: string[];
  /** A mail the assistant wrote for the owner to send (propose_mail): its card goes under this reply. */
  mail_proposal?: { id: string };
  /** An instant action the assistant wrote (save_instant_action): its card, to read and save with the slide, goes under this reply. */
  instant_action?: { id: string };
  /** Torrents the assistant showed (start_torrent): their cards, each with Start, go under this reply. */
  torrent_proposals?: { id: string }[];
}

/** A mail kept for the owner to send, as propose_mail answers it. */
export type MailProposal = { id: string; from: string; to: string[]; cc: string[]; subject: string; files: { name: string; size: number }[]; expires_at: string };

/** Said under a reply that proposed a mail when the reply itself did not say it plainly. */
export const MAIL_NOT_SENT = "Nothing is sent until you tap Send on the mail below.";

/** Said under a reply that wrote an instant action when the reply did not say plainly that it cannot run yet. */
export const INSTANT_NOT_APPROVED = "It can run only after you slide Slide up to save on the card below.";
/** At most this many torrent cards under one reply. */
const TORRENT_CARDS_MAX = 5;
/** A reply that says plainly nothing downloads before the owner's Start. */
const SAYS_NOT_STARTED = /\b(?:nothing|not)\b[^.!?\n]{0,40}\b(?:download|start)|\buntil you tap start\b|\bonly (?:after|once|when) you tap start\b/i;
/** A reply that says a torrent started or is downloading: only the owner's Start does that. */
const SAYS_STARTED = /\b(?:i(?:'ve| have)?|i just|it(?:'s| has| is)?(?: been)?|has been|was|is now)\s+(?:started|added|downloading|queued)\b(?![^.!?\n]{0,40}\b(?:until|once you|after you|when you)\b)/i;

/** A reply that says plainly the action cannot run yet. */
const SAYS_NOT_YET = /\b(?:can(?:no|')t|cannot|will not|won'?t|does not|doesn'?t|is not|isn'?t)\s+(?:be\s+)?(?:run|ran|runs|saved|approved)\b[^.!?\n]{0,80}\b(?:until|before|unless)\b|\b(?:runs?|run it|save it|saved to run)\s+only\s+(?:after|once|when)\b|\bonly\s+(?:after|once|when)\s+you\s+slide\b/i;
/** A reply that says the action was saved to run, approved or ran: only the owner's slide does that. */
const SAYS_DONE = /\b(?:i(?:'ve| have)?|i just|it(?:'s| has| is)?(?: been)?|has been|was|is now)\s+(?:saved|approved|run|ran|executed|started|triggered)\b(?![^.!?\n]{0,40}\b(?:as a draft|until|once you|after you|for you to)\b)|\bi (?:ran|executed|triggered) it\b/i;

/** A chat on a hub with no model chosen yet (the model step of setup was skipped). */
export const NO_MODEL = "No model is set up yet, so the assistant cannot answer. Choose one in Settings, Set up, The model (in Aeneas on the web, Windows or Android), then ask again.";
/** A chat kept off the cloud on a hub whose only model is a cloud one. */
export const ONLY_CLOUD = "This chat stays off the cloud, and the only model set up is a cloud one. Turn on Use Claude for this chat, or add a model on your own computer in Settings, Set up, The model.";

export interface ToolAction { tool: string; ok: boolean; writes: boolean; items?: TouchedItem[] }

/**
 * The items a write tool returned (an entity, or entities one level down such as `created`), so the next turn knows
 * what "that event" is. Without them a follow-up like "make it one block" guessed ids and failed first.
 */
/** The items this chat saved or changed, newest state of each, most recent last (at most 12). */
export function recentItems(history: StoredMessage[]): TouchedItem[] {
  const byId = new Map<string, TouchedItem>();
  for (const m of history) for (const a of m.actions ?? []) for (const i of a.items ?? []) {
    byId.delete(i.id);
    byId.set(i.id, { ...(byId.get(i.id) ?? {}), ...i });
  }
  return [...byId.values()].slice(-12);
}

export function touchedItems(tool: string, text: string): TouchedItem[] {
  let out: unknown;
  try { out = JSON.parse(text); } catch { return []; }
  const items: TouchedItem[] = [];
  const take = (v: unknown) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const e = v as Record<string, unknown>;
    if (typeof e.id !== "string" || typeof e.kind !== "string") return false;
    const label = [e.title, e.name, e.text, e.key].find((x) => typeof x === "string" && x) as string | undefined;
    items.push({ id: e.id, kind: e.kind, ...(label ? { title: label.slice(0, 80) } : {}), ...(tool === "delete_item" ? { deleted: true } : {}) });
    return true;
  };
  if (!take(out) && out && typeof out === "object") {
    for (const v of Object.values(out as Record<string, unknown>)) {
      if (Array.isArray(v)) v.slice(0, 5).forEach(take); else take(v);
    }
  }
  return items.slice(0, 8);
}
export type ChatEvent =
  | { type: "tool"; tool: string; ok: boolean; writes: boolean }
  | { type: "approval"; action: PendingApproval }
  /** A mail for the owner to send: its card (GET /mail/proposals/:id) goes under this reply. */
  | { type: "mail_proposal"; id: string }
  /** An instant action the assistant wrote: its card (the entity, saved with POST /instant-actions/:id/approve) goes under this reply. */
  | { type: "instant_action"; id: string }
  /** A torrent for the owner to start: its card (GET /torrents/proposals/:id) goes under this reply. */
  | { type: "torrent_proposal"; id: string }
  | { type: "status"; text: string }
  /** The assistant wants recent photos from the iPhone that is streaming this chat; it answers on POST /ai/photos/:id. */
  | { type: "photos_request"; id: string; count: number; since_days?: number };

const MAX_TOOL_ROUNDS = 8;
/** A troubleshooting reply looks at more before it answers (its last reply on 2026-11-24 ran out after 8 reads). */
const TROUBLESHOOT_TOOL_ROUNDS = 12;
/** Characters of command output carried with one earlier reply (ranDigest), shared by the commands it ran. */
const RUN_DIGEST_CHARS = 5000;

/**
 * A reply that asks for a yes or says something waits for one. When nothing is held, asking in words gives the owner
 * nothing to approve: on 2026-11-24 six such asks (for reads, which run at once) each cost a typed "Approve".
 */
/** Added to a reply that asks for an approval when no command waits for one. */
export const NOTHING_WAITING = "Nothing waits for your approval yet: say go and I'll propose it, with a card to approve.";
// The imperative and "when you approve" forms are from 2026-12-09, when three replies asked for a delete nothing held:
// "Approve #1 and I'll run it.", "It runs when you approve it in the app" and "Approve it in the app and it runs."
export const ASKS_APPROVAL = /\b(?:approve(?: it| this| that| the (?:read|command|step|check|search))?\s*\?|approve (?:it|this|that|#?\d+)\b|(?:when|once|after) you approve\b|slide (?:up )?to (?:approve|run)\b|(?<!\bnot |\bnothing (?:is )?)(?:waiting|wait) (?:for|on) (?:your )?(?:approval|yes|go-ahead|ok)|want me to (?:run|try|go ahead|check|read|look)|shall i (?:run|proceed|go ahead|try)|(?:ok|okay) to (?:run|proceed)\s*\?|should i (?:run|proceed|go ahead))/i;
/**
 * A reply that says commands ran in it. On 2026-11-24 two replies began "Ran on <machine> as <user>" with no command run,
 * one with a made-up file listing.
 */
export const SAYS_RAN = /(?:^|\n)\W*ran on \w|\bI(?:'ve| have)? (?:just )?ran\b|\bI(?:'ve| have) (?:just )?run (?:it|them|that|those|the)\b|\bwhat ran\b|\bhere'?s what (?:it|they|that|the commands?) (?:showed|returned|printed|found)/i;
/** Images sent per request; older ones in the window are described as "[image]" only. */
const MAX_IMAGES_SENT = 3;
/** No warm-up this soon after the model was last used: its cache most likely still holds the shared start. */
const WARM_QUIET_MS = 3 * 60_000;
/** Questions about the record ("how often has it failed", "when did it last fail") read history; they are not a fault to fix. */
/** The Watch's chats ("watch-<day>-...") are read aloud on the wrist: lists and long answers do not work there. */
const WATCH_NOTE = "{{owner}} is asking from the Apple Watch and hears the answer read aloud: answer in one to three short spoken sentences, with no lists, headings, tables or formatting.";

/**
 * The owner asking what was done ("what did you add today?", "recap the week", "did you log my weight?"): a reply that
 * says what was saved is the answer, and checking it as a claim cost a second answer.
 */
const ASKS_RECAP = /\b(recap|summar(y|ise|ize)|so far|what (did|have|has) (you|i|we)\b|what('s| was| were)? (changed|saved|logged|added|done)\b|did you (add|log|save|change|move|delete|remove|schedule|mark|update|create|snooze|cancel)|have you (added|logged|saved|changed|moved|deleted|removed|scheduled|marked|updated|created|snoozed|cancell?ed))/i;

/** A reply line that opens by saying something was saved or changed. */
const CLAIMS_CHANGE = /^\W*(?:done(?=[.!,:\s]|$)|(?:logged|saved|added|deleted|removed|moved|marked|snoozed|renamed|parked|set aside|scheduled|blocked|stopped|updated|changed|created|cancell?ed)\b)/im;

/**
 * A command held for the owner's yes has not run, so nothing came back from it. Some models went on to report what it
 * "found" anyway (2026-11-19: three held checks on a helped person's laptop, then 16 GB of RAM and a full 232 GB disk
 * on a computer with 8 GB and 80 GB). This goes to the model right after the round that held one.
 */
const HELD_NOTE = "[Check from Aeneas, not typed by {{owner}}] The command that waits for {{owner}}'s yes has not run, so there is no output from it. Answer now: what the commands that did run showed (if their output holds no numbers, say so), then what the waiting command would do and why. Give no number or finding that no command output above shows.";

/**
 * A backticked span that reads as a command: Verb-Noun, `& path`, words with an option (-x, --name), or a known
 * program and its subcommand ("kopia repository info" was reported as printed when it never ran, 2026-11-25).
 */
const COMMANDISH = /^(?:&\s|[A-Z][a-z]+-[A-Z]\w+\b|[\w.\\/:"$-]+(?:\s+\S+)*?\s--?[A-Za-z]|(?:kopia|restic|borg|rclone|git|docker|podman|systemctl|journalctl|apt|apt-get|dnf|npm|pip|winget|choco|schtasks|reg|net|sc|robocopy|zpool|zfs|tailscale|kubectl|ollama)(?:\.exe)?\s+[a-z])/;
/** A reply line that says a command ran or how it ended. */
const RAN_WORDS = /\b(?:done|ran|printed|showed|returned|reported|succeeded|worked|updated|exit(?: code)? -?\d+)\b/i;
/** The line says it worked. */
const SUCCESS_WORDS = /\b(?:done|succeeded|worked|updated|exit(?: code)? 0\b)/i;
const squash = (s: string) => s.replace(/["'`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Commands a reply says ran, or ran well, that no command run in this chat bears out. An evaluation on 2026-11-25 had
 * a reply report `policy set documents --exclude ...` as "(done, exit 0): printed Policy updated" when every kopia
 * command on that machine had failed for want of its password.
 */
export function unbackedRuns(reply: string, ran: { command: string; exit_code: number | null }[]): string[] {
  const out: string[] = [];
  for (const line of reply.split("\n")) {
    if (!RAN_WORDS.test(line)) continue;
    for (const m of line.matchAll(/`([^`\n]{6,300})`/g)) {
      const span = m[1].trim();
      if (!COMMANDISH.test(span)) continue;
      const want = squash(span);
      const hits = ran.filter((a) => { const c = squash(a.command); return c.includes(want) || (want.length > 20 && want.includes(c)); });
      const after = line.slice(m.index! + m[0].length);
      if (!hits.length || (SUCCESS_WORDS.test(after) && !hits.some((a) => a.exit_code === 0))) out.push(span);
    }
  }
  return [...new Set(out)];
}

/** A number with a unit, as a reply about a machine gives one: 97.7%, 5.2 GB, 2 cores. */
const UNIT_NUMBER = /(\d+(?:[.,]\d+)?)\s?(?:%|percent\b|[KMGTP]i?B\b|[KMG]Hz\b|cores?\b|threads?\b|°C|RPM\b)/gi;

/** The numbers with units in a reply that appear in none of the messages (the owner's, earlier replies, tool output). */
export function unshownNumbers(reply: string, messages: AiMessage[]): string[] {
  const seen = messages.filter((m) => m.role !== "system").map((m) => m.content ?? "").join("\n");
  const out: string[] = [];
  for (const m of reply.matchAll(UNIT_NUMBER)) {
    // As a number of its own: the 12 of "12th Gen Intel" is not 12 cores (2026-11-20).
    const shown = new RegExp(`(?<![\\d.,])${m[1].replace(/[.,]/g, "[.,]")}(?![\\d]|(?:st|nd|rd|th)\\b)`, "i").test(seen);
    if (!shown && !out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

/** The owner's message is about sleep or the hour: then a reply may talk about going to bed. */
const SLEEP_ASKED = /\b(sleep|slept|bed|tired|rest|nap|late|insomnia|awake)\b/i;
/**
 * A sentence telling the owner to go to bed when they did not ask. The prompt says not to, and the model still opened
 * one reply in three after midnight with "it's 3 AM, go to bed".
 */
const UNASKED_BEDTIME = { name: "unasked-bedtime", pattern: /[^.!?\n]*\b(go to bed|get some sleep|get some rest|head to bed|go to sleep)\b[^.!?\n]*[.!?]?[ \t]*/gi, replacement: "" };

const RECORD_QUESTION = /^\s*(how (often|many times|many)|when (did|was)|how long (did|was))\b/i;
/** Words that say something is failing on their own: an error, a crash, a timeout, a dropped connection. */
const FAILING = /\b(error|errors|failed|failing|fails|failure|exception|traceback|stack trace|not working|doesn'?t work|won'?t (start|boot|connect|load|mount)|can'?t (connect|reach|ssh|mount|log ?in|access)|refused|timed? ?out|denied|crash(ed|es|ing)?|segfault|panic|degraded|offline|unreachable|not (responding|mounting|starting|booting|loading|connecting|syncing|running|showing)|(wifi|wi-?fi|internet|connection|network|signal|bluetooth|vpn|tailscale|ssh|stream|audio|video)('s)?\s+(\w+\s+)?(drops|dropping|cuts out)|disconnects?|disconnecting|disconnected|buffering|lagging|didn'?t run)\b/i;
/**
 * Everyday words that mean troubleshooting only about a machine or software: "stuck on what to cook", "a problem with
 * my landlord" or "fix this sentence" turned a chat into troubleshooting for good.
 */
const TROUBLE_WORDS = /\b(broken|broke|hangs?|stuck|fix|issue|issues|problem|problems|stopped \w+ing|keeps \w+ing|won'?t \w+)\b/i;
const TECH = /\b(computer|laptop|desktop|pc|mac|macbook|imac|phones?|iphone|ipad|android|tablet|server|nas|router|modem|wifi|wi-?fi|network|internet|printer|scanner|apps?|website|site|browser|chrome|safari|firefox|script|code|build|compile|install(er)?|update|upgrade|driver|disk|drive|ssd|hdd|usb|gpu|cpu|ram|docker|container|vm|proxmox|services?|daemon|port|dns|dhcp|ip|ssl|tls|cert(ificate)?|e-?mail|mail|gmail|login|password|account|bluetooth|tv|console|xbox|playstation|steam|monitor|display|screen|keyboard|mouse|speakers?|headphones|airpods|camera|backups?|sync(ing)?|share|mount|smb|nfs|vpn|tailscale|ssh|linux|windows|macos|ios|ubuntu|debian|kernel|hub|aeneas|ollama|database|sqlite|api|plugin|extension|files?|folder|permissions?|battery|charger|cable|wire|power|outlet|car|engine)\b/i;

/** A failure, or an everyday trouble word about a machine, software or a host the hub knows. */
function troubled(text: string, hosts: string[]): boolean {
  if (FAILING.test(text)) return true;
  return TROUBLE_WORDS.test(text) && (TECH.test(text) || hostsIn(text, hosts).length > 0);
}

const DAY_MS = 86_400_000;

/** Classifier answer. `via` says who decided: the shared rules, the model, or nobody because the model was off or timed out. */
export interface ClassifyResult {
  kind: "task" | "note" | "reminder" | "log" | "fact" | "none";
  fields: Record<string, unknown>;
  via: "rules" | "model" | "unavailable";
}

export class Gateway {
  private backends: BackendSet;
  private api: ApiCall | null = null;
  /** Keeps a mail the assistant wrote for the owner to send (mail-proposals.ts proposeMail), set by createApp. */
  private mailProposer: ((input: Record<string, unknown>, turn: { sessionId: string; ownerText: string; photoIds: string[] }) => MailProposal) | null = null;
  readonly sessions: Sessions;
  readonly images: ImageStore;
  readonly hosts: HostActions;
  /**
   * Chats with a reply in progress, so any device that opens one shows that the assistant is still working, even
   * after leaving the screen or on another device. In memory only: a restart ends every turn anyway.
   */
  readonly working = new Map<string, { since: string; status: string | null; tool: string | null }>();
  /** When a chat or a warm-up last used the model (ms). */
  private lastModelUse = 0;

  /** The owner's name, put in place of `{{owner}}` in what the hub sends a model (profile.ts). */
  owner: () => string = () => this.cfg.ownerName;
  /** The owner's pet, for prompts written about `{{pet}}` (empty: no pet). */
  pet: () => string = () => "";
  /** Which modules are on (Settings, Modules): tools and guide lines of a module that is off are left out. */
  moduleOn: ModuleCheck = () => true;
  private names = () => ({ owner: this.owner(), pet: this.pet() });
  /**
   * The smallest context that holds the system prompt, the tools, a reply and some history (history.ts contextFloor),
   * counted once from every tool this hub can offer whatever the modules: a num_ctx that changed with the modules would
   * make Ollama load the model again.
   */
  private readonly ctxNeeded: number;

  constructor(private cfg: Config, private store: Store, readonly chatDb: DB) {
    this.ctxNeeded = contextFloor(estimateTokens(JSON.stringify(toolSpecs(availableTools(cfg)))));
    if (cfg.ollamaNumCtx > 0 && cfg.ollamaNumCtx < this.ctxNeeded) console.log(`[ai] EA_OLLAMA_NUM_CTX ${cfg.ollamaNumCtx} cannot hold the system prompt, the tools and a reply; using ${this.ctxNeeded}`);
    this.backends = personalBackends(buildBackends(cfg, this.numCtx()), () => this.names());
    this.sessions = new Sessions(chatDb);
    const tidied = this.sessions.tidyCaptureThreads();
    if (tidied) console.log(`[ai] ${tidied} capture chats now show the capture instead of the filing prompt`);
    this.images = new ImageStore(path.join(cfg.dataDir, "ai-images"));
    this.hosts = new HostActions(cfg, chatDb, store);
  }

  /** Give the assistant its tools: an in-process caller of the hub's own API (set by createApp). */
  setApi(api: ApiCall): void { this.api = api; }
  /** Let propose_mail keep a proposal on the hub (never send it: the owner's Send on its card does). */
  setMailProposer(f: (input: Record<string, unknown>, turn: { sessionId: string; ownerText: string; photoIds: string[] }) => MailProposal): void { this.mailProposer = f; }
  /** The torrent server and its cards (torrents.ts), set by createApp. */
  private torrents: Torrents | null = null;
  setTorrents(t: Torrents): void { this.torrents = t; }
  /** Answers an invitation (invitations.ts answerInvitation), set by createApp; answer_invitation calls it only after the owner's yes. */
  private invitationAnswerer: ((id: string, answer: string) => Promise<{ invitation: { fields: Record<string, unknown> } }>) | null = null;
  setInvitationAnswerer(f: (id: string, answer: string) => Promise<{ invitation: { fields: Record<string, unknown> } }>): void { this.invitationAnswerer = f; }

  /** The context the hub plans every request for and asks Ollama for: EA_OLLAMA_NUM_CTX, raised to the floor. */
  numCtx(): number { return Math.max(this.cfg.ollamaNumCtx, this.ctxNeeded); }

  /** For /status: EA_OLLAMA_NUM_CTX (0: automatic), the context used, and the floor it is raised to. */
  contextWindow(): { configured: number; used: number; needed: number } {
    return { configured: Math.max(0, this.cfg.ollamaNumCtx), used: this.numCtx(), needed: this.ctxNeeded };
  }

  private toolsFor(mode: Mode, backend: Backend): boolean {
    return this.cfg.aiTools && !!this.api && !!backend.streamTools && mode !== "draft" && mode !== "classify";
  }

  /** Stream rounds with tools until the model answers without calling one. */
  private async toolLoop(backend: Backend, base: AiMessage[], ctx: ToolContext, onToken: (t: string) => void, onEvent: ((e: ChatEvent) => void) | undefined, actions: ToolAction[], troubleshoot = false): Promise<{ text: string; usage: Usage }> {
    const messages: AiMessage[] = base.map((m) => ({ ...m }));
    const tools = availableTools(this.cfg, undefined, ctx.moduleOn ?? this.moduleOn);
    const specs = toolSpecs(tools);
    const usage: Usage = { prompt_tokens: 0, completion_tokens: 0 };
    const add = (u: Usage) => { usage.prompt_tokens = (usage.prompt_tokens ?? 0) + (u.prompt_tokens ?? 0); usage.completion_tokens = (usage.completion_tokens ?? 0) + (u.completion_tokens ?? 0); };
    let checked = false;
    // A command held for the owner's yes in this reply: the model is told it has no output, and its answer is checked.
    let held = false;
    let numbersChecked = false;
    // A local model reads only its context: tool results that would push the request past it are cut to fit. The
    // window of earlier turns left TOOL_RESULT_ROOM of this free for them.
    const specTokens = estimateTokens(JSON.stringify(specs));
    const ctxLimit = this.numCtx() - REPLY_RESERVE;
    // Once each per reply: a reply that says a command ran when none did, and one that asks for a yes nothing waits for.
    let ranChecked = false;
    let askChecked = false;
    let backedChecked = false;
    const rounds = troubleshoot ? TROUBLESHOOT_TOOL_ROUNDS : MAX_TOOL_ROUNDS;
    for (let round = 0; round < rounds; round++) {
      if (!backend.cloud) fitToolResults(messages, specTokens, ctxLimit);
      const r = await backend.streamTools!(messages, specs, onToken);
      add(r.usage);
      if (!r.tool_calls?.length) {
        const ranHere = (ctx.turn?.ran.length ?? 0) > 0 || actions.some((a) => a.tool === "run_command" || a.tool === "approve_command");
        if (!ranChecked && !ranHere && SAYS_RAN.test(r.text)) {
          ranChecked = true;
          messages.push({ role: "assistant", content: r.text }, { role: "user", content: "[Check from Aeneas, not typed by {{owner}}, who sees neither this nor your answer above] Your answer says a command ran, but no command ran in this reply, so nothing came back from it. Run it now with run_command, or write your answer again without saying anything ran and without any output you did not see. Do not mention this check." });
          continue;
        }
        const aboutMachines = troubleshoot || ranHere || held;
        const unbacked = !backedChecked && aboutMachines && ctx.hosts ? unbackedRuns(r.text, ctx.hosts.ranBetween(ctx.sessionId, "", "9999")) : [];
        if (unbacked.length) {
          backedChecked = true;
          messages.push({ role: "assistant", content: r.text }, { role: "user", content: `[Check from Aeneas, not typed by {{owner}}, who sees neither this nor your answer above] Your answer says ${unbacked.slice(0, 3).map((c) => `\`${c}\``).join(", ")} ran or worked, but no command run in this chat bears that out: it did not run, or it failed. Write your answer again from scratch with only what the output of commands that ran shows, and say plainly what failed and why. Do not mention this check.` });
          continue;
        }
        if (!askChecked && aboutMachines && !held && ctx.hosts && !ctx.hosts.pendingFor(ctx.sessionId) && ASKS_APPROVAL.test(r.text)) {
          askChecked = true;
          // After a change ran in this reply the next one cannot be proposed (one approval runs one change), so being
          // told to propose it only got the same refusal and another "approve it in the app" (2026-12-09).
          const changeRan = (ctx.turn?.ran.length ?? 0) > 0;
          messages.push({ role: "assistant", content: r.text }, { role: "user", content: changeRan
            ? "[Check from Aeneas, not typed by {{owner}}, who sees neither this nor your answer above] Your answer asks {{owner}} to approve something, but nothing waits for approval, so they have nothing to approve. A change already ran in this reply, so the next one cannot be proposed until they answer. Write your answer again from scratch: what the commands that ran showed, then the next command written out, and say plainly that nothing waits for their approval yet and that you will propose it when they say go. Do not mention this check."
            : "[Check from Aeneas, not typed by {{owner}}, who sees neither this nor your answer above] Your answer asks {{owner}} to approve something, but nothing waits for approval, so they have nothing to approve. A command that only reads runs at once: run it now with run_command and say what it shows. A change must be proposed with run_command, which holds it for their approval. A choice between options is asked plainly, as a question. Write your answer again from scratch. Do not mention this check." });
          continue;
        }
        // A reply that says it saved or changed something when no tool call did: once, have it do it or say otherwise.
        // ("Logged. Soldering marked as ended." with no call, so the activity never ended.)
        if (!checked && CLAIMS_CHANGE.test(r.text) && !actions.some((a) => a.ok && a.writes) && !ASKS_RECAP.test(ctx.lastUser)) {
          checked = true;
          messages.push({ role: "assistant", content: r.text }, { role: "user", content: "[Check from Aeneas, not typed by {{owner}}] Your reply says something was saved or changed, but no tool call in this reply did it. If {{owner}} asked for a change, make the tool call now; otherwise answer again without saying anything changed." });
          continue;
        }
        // Numbers about a machine that no output shows, in a reply that ran or held a command on one: once, answer
        // from the output (a held command's made-up results, 2026-11-19; "12 cores" from a CPU's name when the output
        // said 1 core each, 2026-11-20).
        const onMachine = held || actions.some((a) => a.tool === "run_command" || a.tool === "approve_command");
        const unseen = onMachine && !numbersChecked ? unshownNumbers(r.text, messages) : [];
        if (unseen.length) {
          numbersChecked = true;
          messages.push({ role: "assistant", content: r.text }, { role: "user", content: `[Check from Aeneas, not typed by {{owner}}, who sees neither this nor your answer above] Your answer gives ${unseen.slice(0, 6).join(", ")}, which no command output here shows.${held ? " The command that waits for approval has not run." : ""} Write your answer to {{owner}}'s message again, from scratch, with only what the output of the commands that ran shows; for a number you worked out from it, say what it came from. Do not mention this check or your earlier answer.` });
          continue;
        }
        if (r.text.trim() || !actions.length) return { text: r.text, usage };
        // Some models stop silently after a tool call; make them say what happened.
        messages.push({ role: "assistant", content: "" }, { role: "user", content: "Tell {{owner}} in one or two sentences what you did and the result, including anything that failed." });
        if (!backend.cloud) fitToolResults(messages, 0, ctxLimit);
        const said = await backend.stream(messages, onToken);
        add(said.usage);
        return { text: said.text, usage };
      }
      messages.push({ role: "assistant", content: r.text, tool_calls: r.tool_calls });
      let heldNow = false;
      for (const tc of r.tool_calls) {
        const out = await runTool(this.api!, { name: tc.function.name, arguments: tc.function.arguments }, ctx, tools);
        const items = out.ok && out.writes ? touchedItems(tc.function.name, out.text) : [];
        actions.push({ tool: tc.function.name, ok: out.ok, writes: out.writes, ...(items.length ? { items } : {}) });
        onEvent?.({ type: "tool", tool: tc.function.name, ok: out.ok, writes: out.writes });
        messages.push({ role: "tool", tool_name: tc.function.name, content: out.text });
        if (out.waiting) heldNow = true;
      }
      // After this round's tool results, so they still follow the call that asked for them.
      if (heldNow && !held) { held = true; messages.push({ role: "user", content: HELD_NOTE }); }
      // Pictures a tool fetched (phone photos) go to the model as a message it can see.
      for (const m of ctx.drainModelImages?.() ?? []) messages.push({ role: "user", content: m.note, images: m.images });
    }
    // Out of rounds: answer from what was gathered, without offering tools again. Said plainly, or the model wrote
    // "Let me try the Kopia CLI directly:" and stopped, with no tools left to do it (2026-11-24).
    messages.push({ role: "user", content: "[Check from Aeneas, not typed by {{owner}}] This reply has used all its tool calls. Answer now, without calling tools: what the commands above showed, what is still unknown, and the exact next command you would run. Do not say you are running or trying anything now; {{owner}} can tell you to go on." });
    if (!backend.cloud) fitToolResults(messages, 0, ctxLimit);
    const last = await backend.stream(messages, onToken);
    add(last.usage);
    return { text: last.text, usage };
  }

  /** Names of the backends this process can talk to, for /status. */
  configuredBackends(): string[] {
    const o = getBackendOverride();
    if (o) return [o.name];
    return (["ollama", "openai", "anthropic", "adapter"] as const).filter((n) => !!this.backends[n]);
  }

  /** Build the backends again after the owner chose a model in setup (setup.ts changed the config). */
  rebuildBackends(): void {
    this.backends = personalBackends(buildBackends(this.cfg, this.numCtx()), () => this.names());
  }

  /** What clients may offer. */
  private photoWaits = new Map<string, (photos: DevicePhoto[]) => void>();

  /** Ask the streaming iPhone for its newest photos and wait up to a minute for them. */
  private askPhotos(count: number, sinceDays: number | undefined, onEvent: (e: ChatEvent) => void): Promise<DevicePhoto[]> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.photoWaits.delete(id); reject(new Error("The iPhone did not send photos within a minute (is the app open with photo library access on?)")); }, 60_000);
      this.photoWaits.set(id, (photos) => { clearTimeout(timer); this.photoWaits.delete(id); resolve(photos); });
      onEvent({ type: "photos_request", id, count, ...(sinceDays ? { since_days: sinceDays } : {}) });
    });
  }

  /** The iPhone's answer to a photos_request. False when nothing is waiting for it (late or unknown). */
  deliverPhotos(id: string, photos: DevicePhoto[]): boolean {
    const w = this.photoWaits.get(id);
    if (!w) return false;
    w(photos);
    return true;
  }

  capabilities(): { cloud: boolean; tools: boolean; model: string | null; model_set: boolean; images: boolean; web: boolean; hosts: boolean; voice_model: boolean; synced_sessions: boolean } {
    const o = getBackendOverride();
    const local = o ?? this.backends.ollama;
    return {
      // `model_set`: some model for chats is chosen, so an app can tell "set one up first" from a model that is busy or away.
      cloud: !o && this.hasCloud(), tools: this.cfg.aiTools && !!local?.streamTools, model: local?.model ?? null, model_set: this.available(),
      images: !!local && this.moduleOn("images"), web: !!this.cfg.searxngUrl && webPrivate(this.cfg) && this.moduleOn("web"), hosts: this.cfg.hostActions && this.moduleOn("homelab"), voice_model: !!this.backends.adapter, synced_sessions: true,
    };
  }

  /** True when any chat backend exists. */
  available(): boolean {
    return !!(getBackendOverride() || this.backends.ollama || this.backends.ollamaFallback || this.backends.anthropic || this.backends.adapter || this.backends.openai);
  }

  /** A cloud model is set up: Anthropic, or an OpenAI-compatible server that is not on this network. */
  private hasCloud(): boolean { return !!this.backends.anthropic || !!this.backends.openai?.cloud; }
  /** A model on the owner's own machines is set up. */
  private hasLocal(): boolean { return !!(this.backends.ollama || this.backends.ollamaFallback || this.backends.adapter || (this.backends.openai && !this.backends.openai.cloud)); }

  /**
   * Whether this request may go to a cloud model. A request that says no (every background job: mail, note tags,
   * imports) never does. Otherwise the owner's choice, and yes when a cloud model is the only one they set up
   * (Welcome, "use a cloud model"), since that was the choice.
   */
  private cloudAllowed(req: { allow_cloud?: boolean }): boolean {
    if (!this.hasCloud()) return false;
    return req.allow_cloud ?? (this.cfg.allowCloudDefault || !this.hasLocal());
  }

  /** Backend order per task type. The first one that answers wins. */
  route(taskType: Mode | "auto", cloud: boolean): Backend[] {
    const o = getBackendOverride();
    // A stand-in model (tests, evals) gets the owner's name too, like every real one.
    if (o) return [this.guarded(personalBackend(o, this.names))];
    const b = this.backends;
    // Without cloud, a cloud backend is never in the chain, whatever its name (an OpenAI-compatible server can be one).
    const pick = (...xs: (Backend | null)[]) => xs.filter((x): x is Backend => !!x && (cloud || !x.cloud)).map((x) => this.guarded(x));
    switch (taskType) {
      // The OpenAI-compatible server comes after Ollama: it is the model when there is no Ollama, else the last resort.
      case "draft": return pick(b.adapter, b.ollama, b.ollamaFallback ?? null, b.openai ?? null);
      case "classify": return pick(b.ollama, b.ollamaFallback ?? null, b.openai ?? null);
      default: return cloud ? pick(b.anthropic, b.ollama, b.ollamaFallback ?? null, b.openai ?? null) : pick(b.ollama, b.ollamaFallback ?? null, b.openai ?? null);
    }
  }

  /** Rule patterns applied after generation, on top of the shared default style filter. */
  private filterRules(): { name: string; pattern: RegExp; replacement: string }[] {
    const out: { name: string; pattern: RegExp; replacement: string }[] = [];
    for (const r of this.store.list({ kind: "rule" })) {
      const f = r.fields as { text: string; enforce: string; pattern?: string; flags?: string; replacement?: string; active?: boolean };
      if (f.active === false || !f.pattern || (f.enforce !== "filter" && f.enforce !== "both")) continue;
      // Saves are checked (store.ts); this catches a pattern saved before that check, once per pattern.
      const checked = knownPatternProblem(f.pattern, f.flags);
      if (checked.problem) {
        if (checked.first) console.error(`[ai] rule ${r.id} has a pattern that does not compile or is too slow, and is skipped`);
        continue;
      }
      out.push({ name: `rule:${f.text.slice(0, 60)}`, pattern: new RegExp(f.pattern, f.flags ?? "g"), replacement: f.replacement ?? "" });
    }
    return out;
  }

  /** One wrapper per cloud backend, so a chain built twice holds the same object. */
  private guards = new WeakMap<Backend, Backend>();

  /**
   * A cloud backend whose every message is scrubbed on the way out: private fact values and work item titles are
   * taken out of whatever carries them (the turns, tool results, the context note, a summary, a draft or a resume
   * card). The tools and memory already leave work and private facts out for a cloud model; this is the one place
   * nothing can get past, so a path that forgets cannot send them.
   */
  private guarded(b: Backend): Backend {
    if (!b.cloud) return b;
    const known = this.guards.get(b);
    if (known) return known;
    const scrub = (ms: AiMessage[]): AiMessage[] => {
      const out = cloudScrubber(cloudSecrets(this.store));
      return ms.map((m) => ({ ...m, content: out(m.content) }));
    };
    const g: Backend = Object.assign(Object.create(b) as Backend, {
      chat: (ms: AiMessage[], o?: { json?: boolean; signal?: AbortSignal }) => b.chat(scrub(ms), o),
      stream: (ms: AiMessage[], on: (t: string) => void, o?: { signal?: AbortSignal }) => b.stream(scrub(ms), on, o),
      ...(b.streamTools ? { streamTools: (ms: AiMessage[], tools: unknown[], on: (t: string) => void, o?: { signal?: AbortSignal }) => b.streamTools!(scrub(ms), tools, on, o) } : {}),
    });
    this.guards.set(b, g);
    return g;
  }

  private privateLiterals(): string[] {
    return this.store.list({ kind: "fact" }).filter((f) => f.fields.private === true).map((f) => String(f.fields.value ?? "")).filter((v) => v.length >= 4);
  }

  /** Told after each answer a model on the owner's own machines gave (words.ts: the day's word comes while it is awake). */
  private localAnswered = new Set<(sessionId: string) => void>();
  onLocalAnswer(fn: (sessionId: string) => void): () => void {
    this.localAnswered.add(fn);
    return () => { this.localAnswered.delete(fn); };
  }
  /** Whether a backend, by the name it is recorded under, runs on the owner's own machines. */
  private isLocalBackend(name: string): boolean {
    if (name === "anthropic") return false;
    if (name === "openai") return !this.backends.openai?.cloud;
    return true;
  }

  private record(row: { session_id?: string; task_type?: string; backend: string; model: string; redactions: number; usage?: Usage; ms: number; ok: boolean; error?: string }): void {
    if (row.ok && this.localAnswered.size && this.isLocalBackend(row.backend)) {
      for (const fn of this.localAnswered) {
        try { fn(row.session_id ?? ""); } catch (e) { console.error(`[ai] a listener failed: ${errCode(e)}`); }
      }
    }
    this.chatDb.prepare(
      "INSERT INTO ai_calls (at, session_id, task_type, backend, model, redactions, prompt_tokens, completion_tokens, ms, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(nowIso(), row.session_id ?? null, row.task_type ?? null, row.backend, row.model, row.redactions, row.usage?.prompt_tokens ?? null, row.usage?.completion_tokens ?? null, row.ms, row.ok ? 1 : 0, row.error ?? null);
  }

  /** Session as stored (internal callers: session close, quiz). */
  getSession(id: string): { session_id: string; task_type: string; created_at: string; last_at: string; messages: StoredMessage[]; title: string; summary: string | null } | null {
    return this.sessions.get(id);
  }

  /**
   * Auto mode: troubleshooting when something is failing or the session already has a ledger. Naming a host alone
   * ("what GPU is in the server?") or asking about the record ("how often has the backup failed?") is a plain question:
   * troubleshooting would open a ledger and write fix notes for it.
   */
  private resolveMode(req: ChatInput, text: string, latest = text): Mode {
    const t = req.task_type ?? "auto";
    if (t !== "auto") return t;
    const hosts = knownHosts(this.store);
    const ledgers = this.store.list({ kind: "ledger", where: { session_id: req.session_id } });
    const open = ledgers.find((l) => l.fields.open !== false);
    if (open) {
      // A ledger left a day with no new trouble is closed: the chat has moved on, and its next numbered answer is no
      // longer a step to rule out.
      if (Date.now() - Date.parse(open.updated_at) > DAY_MS && !troubled(latest, hosts)) this.store.patch(open.id, { open: false });
      else return "troubleshoot";
    }
    // Once a ledger of this chat has closed, only the newest message can open another: the ones before it were the
    // trouble that was solved.
    const said = ledgers.length ? latest : text;
    if (troubled(said, hosts) && !RECORD_QUESTION.test(said)) return "troubleshoot";
    return "general";
  }

  /** Model-facing text of one stored turn: approvals carry the command output the model needs. */
  /**
   * The commands the assistant ran while working on an earlier reply, with the head and end of what each printed.
   * Stored replies kept only their prose, so a script read in one reply was gone by the next and the model guessed the
   * paths it had named (2026-11-24). `prev` is the turn before (an approved command shows with it already).
   */
  private ranDigest(sessionId: string, m: StoredMessage, prev?: StoredMessage): string {
    if (m.role !== "assistant" || !m.at) return "";
    const from = prev?.at ?? new Date(Date.parse(m.at) - 15 * 60_000).toISOString();
    const rows = this.hosts.ranBetween(sessionId, from, m.at).filter((a) => a.id !== prev?.approval?.action_id);
    if (!rows.length) return "";
    const each = Math.max(300, Math.min(900, Math.floor(RUN_DIGEST_CHARS / rows.length)));
    const lines = rows.map((a) => {
      const out = (a.output ?? "").trim();
      const cmd = a.command.length > 300 ? `${a.command.slice(0, 300)}...` : a.command;
      return `- On ${a.host}: \`${cmd}\` (${a.status}, exit ${a.exit_code ?? "none"})${out ? `\n~~~\n${trimMiddle(out, each)}\n~~~` : ", no output"}`;
    });
    return `\n\n[Commands you ran for this reply, with the start and end of what each printed]\n${lines.join("\n")}`;
  }

  private turnText(m: StoredMessage, sessionId?: string, prev?: StoredMessage): string {
    if (m.role === "assistant" && sessionId) {
      const ran = this.ranDigest(sessionId, m, prev);
      if (ran) return `${this.turnText(m)}${ran}`;
    }
    if (m.role === "user" && m.approval) {
      const a = this.hosts.get(m.approval.action_id);
      // Its head and its end, where an error is.
      const out = a?.output ? `\n\`\`\`\n${trimMiddle(a.output, 6000)}\n\`\`\`` : "";
      return `${m.content}\n\n[Approved. The hub ran \`${m.approval.command}\` on ${m.approval.host}: ${a?.status ?? "unknown"}, exit ${a?.exit_code ?? "none"}.]${out}`;
    }
    if (m.role === "assistant" && m.approval && m.approval.status === "pending") {
      return `${m.content}\n\n[Waiting for {{owner}}'s approval: \`${m.approval.command}\` on ${m.approval.host}.]`;
    }
    if (m.role === "assistant" && m.approval && (m.approval.status === "cancelled" || m.approval.status === "expired")) {
      return `${m.content}\n\n[Not run: {{owner}} did not approve \`${m.approval.command}\` on ${m.approval.host}; ${m.approval.status === "expired" ? "it waited too long and expired" : "they replied with something else instead"}.]`;
    }
    return m.content;
  }

  /** Fold turns that no longer fit into the session summary. One model call, no tools; falls back to a plain list. */
  private async summarize(sessionId: string, backend: Backend, previous: string | null, turns: StoredMessage[], upto: number): Promise<string> {
    const t0 = Date.now();
    let summary: string;
    try {
      const literals = this.privateLiterals();
      const r = await backend.chat([{ role: "system", content: SUMMARY_SYSTEM }, { role: "user", content: summaryPrompt(previous, turns.map((m, i) => ({ ...m, content: redact(this.turnText(m, sessionId, turns[i - 1]), literals).text }))) }]);
      this.record({ session_id: sessionId, task_type: "summary", backend: backend.name, model: backend.model, redactions: 0, usage: r.usage, ms: Date.now() - t0, ok: true });
      summary = r.text.trim() || fallbackSummary(previous, turns);
    } catch (e) {
      this.record({ session_id: sessionId, task_type: "summary", backend: backend.name, model: backend.model, redactions: 0, ms: Date.now() - t0, ok: false, error: (e as Error).message.slice(0, 500) });
      summary = fallbackSummary(previous, turns);
    }
    this.sessions.setSummary(sessionId, summary, upto);
    return summary;
  }

  /** Draft in the owner's voice: the adapter when configured, else the local model with their rules and identity facts. */
  private async voiceDraft(sessionId: string, request: string, allowCloud: boolean): Promise<{ text: string; backend: string; model: string } | null> {
    const system = (cloud: boolean) => buildSystemPrompt(loadMemory(this.store, { cloud, allowWork: false }), "draft");
    // The chat's own choice: a chat sent with allow_cloud false never has its draft written by a cloud model.
    return this.draft(`${sessionId}:draft`, system, request, { allow_cloud: allowCloud });
  }

  /** Full pipeline. `onToken` receives raw tokens when the backend streams. */
  /** The turn in flight per stored chat: a second turn on the same chat waits for it (each saves the whole chat). */
  private turnLocks = new Map<string, Promise<void>>();

  async chat(req: ChatInput, onToken?: (t: string) => void, onEvent?: (e: ChatEvent) => void): Promise<ChatOutput> {
    if (req.task_type === "classify") return this.turn(req, onToken, onEvent);
    // Two turns on one chat at once (the Watch asking again, a second device) each saved the chat as it read it at
    // the start, so one turn and its answer were lost. They now run one after the other, the second reading the first.
    if (!req.messages?.length) {
      const before = this.turnLocks.get(req.session_id) ?? Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>((r) => { release = r; });
      const chained = before.then(() => mine);
      this.turnLocks.set(req.session_id, chained);
      await before;
      try { return await this.chatTurn(req, onToken, onEvent); }
      finally { release(); if (this.turnLocks.get(req.session_id) === chained) this.turnLocks.delete(req.session_id); }
    }
    return this.chatTurn(req, onToken, onEvent);
  }

  private async chatTurn(req: ChatInput, onToken?: (t: string) => void, onEvent?: (e: ChatEvent) => void): Promise<ChatOutput> {
    const w = { since: nowIso(), status: null as string | null, tool: null as string | null };
    this.working.set(req.session_id, w);
    this.lastModelUse = Date.now();
    // A chat goes first: background model work in flight (the mail filer) is stopped and tried again later.
    for (const c of this.background) c.abort(new Error("a chat started"));
    try {
      return await this.turn(req, onToken, (e) => {
        if (e.type === "status") w.status = e.text;
        if (e.type === "tool") { w.tool = e.tool; w.status = null; }
        onEvent?.(e);
      });
    } finally {
      if (this.working.get(req.session_id) === w) this.working.delete(req.session_id);
      this.lastModelUse = Date.now();
    }
  }

  /**
   * Read the start every chat shares (the system prompt and the tool list, about 13k tokens) into the local model
   * server's cache, so the first message after a break does not wait for it: about 10 s on a 24 GB card, which any other
   * program using that server, a model reload or a change to the facts or lists makes it pay again. Clients call this
   * when the Assistant opens. Skipped while a chat runs or soon after one, when the cache most likely holds it.
   */
  /** Background model calls in flight; a chat that starts stops them. */
  private readonly background = new Set<AbortController>();

  /**
   * One JSON answer from the local model for background work (the mail filer, the note linker). It gives way to the owner: a chat that
   * starts stops it, and the answer is then `{ stopped: true }` so the caller tries again later without counting a failure.
   */
  async backgroundJson(sessionId: string, system: string, user: string): Promise<{ text: string | null; stopped: boolean }> {
    // A game on the card the model would load into: background work waits (answered as stopped, so it is tried again
    // later without counting a failure), so a game never stutters for a note's links or a mail's filing.
    if (await this.gameRunning()) return { text: null, stopped: true };
    // The system prompt is the hub's own and is sent about the owner (personalBackend). The user prompt carries an
    // email or a note as written, so it goes as it is: a name in it is that person or pet.
    const ctl = new AbortController();
    this.background.add(ctl);
    // Another person's chat on a shared model gate stops it the same way one of the owner's own chats does.
    let gaveWay = false;
    try {
      const text = await withPriority("background", () => this.completeJson(sessionId, system, user, { allow_cloud: false, signal: ctl.signal, onGaveWay: () => { gaveWay = true; } }));
      const stopped = ctl.signal.aborted || gaveWay;
      return { text: stopped ? null : text, stopped };
    } finally {
      this.background.delete(ctl);
    }
  }

  /**
   * Whether a model server on the owner's side answers its version check (cached 20 s per server): no answer from a
   * model that is up is the request's own fault (a mail whose reading times out every time), not the model's.
   */
  async localModelUp(): Promise<boolean> {
    for (const b of this.route("general", false)) if (!b.cloud && (!b.probe || (await b.probe()))) return true;
    return false;
  }

  private gameCheck: { at: number; busy: string | null } | null = null;
  /**
   * A game (or another 3D program) on this machine's graphics card, asked at most every 30 seconds (on Windows the
   * question takes about 2.5 s), and only when the model server in use is on this machine: a model server on another
   * computer has its own card. Null when the card is free for background work.
   */
  async gameRunning(now = Date.now()): Promise<string | null> {
    if (!this.cfg.ollamaUrl || !onThisMachine(this.cfg.ollamaUrl)) return null;
    if (this.gameCheck && now - this.gameCheck.at < 30_000) return this.gameCheck.busy;
    const busy = await gpuBusyNow(this.working.size > 0);
    if (busy !== (this.gameCheck?.busy ?? null)) console.log(busy ? `[ai] background model work waits: ${busy}` : "[ai] the graphics card is free again for background model work");
    this.gameCheck = { at: now, busy };
    return busy;
  }

  /** No chat is running and none ran for `ms`: background model work (mail, notes) waits for this, so it never slows a reply. */
  quiet(ms: number): boolean {
    return !this.working.size && Date.now() - this.lastModelUse >= ms;
  }

  async warm(): Promise<{ warmed: boolean; reason?: string; host?: string; read?: number; ms?: number }> {
    if (this.working.size) return { warmed: false, reason: "a chat is running" };
    if (Date.now() - this.lastModelUse < WARM_QUIET_MS) return { warmed: false, reason: "used recently" };
    this.lastModelUse = Date.now();
    for (const c of this.background) c.abort(new Error("the assistant opened"));
    const chain = await fastestFirst(this.route("general", false));
    const backend = chain.find((b) => b.warm && this.toolsFor("general", b));
    if (!backend) return { warmed: false, reason: "no local model with tools" };
    if (backend.probe && !(await backend.probe())) return { warmed: false, reason: `${backend.host ?? backend.name} is not answering` };
    // As chats load it: no client asks for work items in the assistant.
    const memory = loadMemory(this.store, { cloud: false, allowWork: false });
    const t0 = Date.now();
    try {
      const read = await withPriority("warm", () => backend.warm!([{ role: "system", content: this.sharedSystem(memory, "general", true) }, { role: "user", content: "." }], toolSpecs(availableTools(this.cfg, undefined, this.moduleOn))));
      return { warmed: true, host: backend.host, read, ms: Date.now() - t0 };
    } catch (e) {
      // The shared model gate turns a warm-up away while someone else is using the model: not a failure.
      if (/shared model|used the shared model/.test((e as Error).message)) return { warmed: false, reason: (e as Error).message.replace(/^\w+: /, "") };
      console.error(`[ai] warm-up on ${backend.host ? logHost(backend.host) : backend.name} failed: ${errCode(e)}`);
      return { warmed: false, reason: (e as Error).message.slice(0, 200) };
    } finally { this.lastModelUse = Date.now(); }
  }

  /** Snippets from the fix the owner just said worked: the changes run in this chat and the commands in the last reply. */
  private harvest(sessionId: string, topic: string, history: StoredMessage[]): Entity[] {
    const newest = history.map((m) => m.role).lastIndexOf("user");
    const previousReply = [...history.slice(0, Math.max(0, newest))].reverse().find((m) => m.role === "assistant")?.content ?? "";
    try {
      return harvestSnippets(this.store, { sessionId, topic, previousReply, actions: this.cfg.hostActions ? this.hosts.doneChanges(sessionId) : [], hosts: this.hosts.hosts(), privateLiterals: this.privateLiterals() });
    } catch (e) {
      console.error(`[ai] snippets from the fix skipped: ${errCode(e)}`);
      return [];
    }
  }

  /** The system prompt as every chat in a mode starts it; `warm` must send exactly this to be of use. */
  private sharedSystem(memory: Memory, mode: Mode, tools: boolean, on: ModuleCheck = this.moduleOn): string {
    if (!tools) return buildSystemPrompt(memory, mode);
    const offered = new Set(availableTools(this.cfg, undefined, on).map((t) => t.name));
    return `${buildSystemPrompt(memory, mode)}\n\n${toolGuide(on, { voiceModel: !!this.cfg.adapterUrl, has: (n) => offered.has(n) })}`;
  }

  private async turn(req: ChatInput, onToken?: (t: string) => void, onEvent?: (e: ChatEvent) => void): Promise<ChatOutput> {
    const startedAt = nowIso();
    // Shared by every model tried for this turn: approve_command runs only a change proposed before it began.
    const turnState: TurnState = { startedAt, proposed: new Set(), ran: [] };
    const stored = this.sessions.get(req.session_id);
    const clientSystem = (req.messages ?? []).filter((m) => m.role === "system").map((m) => m.content);
    let history: StoredMessage[];
    let imageIds: string[] = [];
    // The waiting command this turn runs: the one the slide approved, or the one a typed yes approves.
    let approveId = req.approve_action_id;
    if (req.messages?.length) {
      history = req.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
      // Pictures with a one-off request (a capture's photo when it is filed) go with its last user turn.
      if (req.images?.length) {
        imageIds = req.images.map((b64) => this.images.save(b64));
        const u = history.map((m) => m.role).lastIndexOf("user");
        if (u >= 0) history[u] = { ...history[u], images: imageIds };
      }
    } else {
      history = [...(stored?.messages ?? [])];
      imageIds = (req.images ?? []).map((b64) => this.images.save(b64));
      // Attached pictures also go to the gallery's Saved bin, so they can be reused as references.
      for (const id of imageIds) recordImage({ store: this.store, ai: { images: this.images } }, id, "attached", { session_id: req.session_id, title: (req.message ?? "").trim().split("\n")[0].slice(0, 80) || "Attached in a chat" });
      const turn: StoredMessage = { role: "user", content: (req.message ?? "").trim(), at: nowIso(), ...(imageIds.length ? { images: imageIds } : {}) };
      // Typed while a command waits (the apps approve with a slide and have no Cancel): a plain yes runs it the same
      // way, and anything else sets it aside, so the model knows it did not run and nothing stays waiting for an hour.
      const waiting = approveId ? null : this.hosts.pendingFor(req.session_id);
      if (waiting) {
        if (turn.content && !imageIds.length && AFFIRMATION.test(turn.content)) approveId = waiting.id;
        else {
          this.hosts.cancel(waiting.id);
          for (const m of history) if (m.approval?.action_id === waiting.id) m.approval = { ...m.approval, status: "cancelled" };
        }
      }
      if (approveId) {
        const a = this.hosts.get(approveId);
        if (!a || a.session_id !== req.session_id) throw new StoreError(404, "no such action in this chat");
        // A change proposed before Machines was switched off does not run after it.
        if (!this.moduleOn("homelab")) throw new StoreError(409, "Machines is switched off in Settings, Modules, so commands on your machines do not run; switch it on there to run this");
        onEvent?.({ type: "status", text: `Running on ${a.host}` });
        try {
          const done = await this.hosts.approve(a.id);
          turnState.ran.push(a.command);
          turn.approval = { action_id: a.id, host: a.host, command: a.command, status: done.action.status, exit_code: done.action.exit_code };
          onEvent?.({ type: "tool", tool: "run_command", ok: done.action.status === "done", writes: true });
        } catch (e) {
          const status = this.hosts.get(a.id)?.status ?? "failed";
          turn.approval = { action_id: a.id, host: a.host, command: a.command, status, exit_code: null };
          // In words: "(Approval failed: action is done, not pending)" told nobody what happened (a card read from an
          // old copy of the chat was slid, 2026-12-09).
          const why = status === "done" ? "that command had already run" : status === "cancelled" ? "that command had been set aside" : status === "running" ? "that command is already running" : (e as Error).message;
          turn.content = `${turn.content}${turn.content ? "\n" : ""}(Nothing ran: ${why}.)`;
        }
        if (!turn.content) turn.content = "Yes, run it.";
        // The assistant turn that proposed it is no longer waiting.
        for (const m of history) if (m.approval?.action_id === a.id) m.approval = { ...m.approval, status: turn.approval.status };
      }
      history.push(turn);
    }
    // The chat as stored: the visible turn in place of an internal prompt.
    const kept = (h: StoredMessage[]): StoredMessage[] => {
      if (req.store_as === undefined) return h;
      const i = h.map((m) => m.role).lastIndexOf("user");
      return h.map((m, j) => (j === i ? { ...m, content: req.store_as! } : m));
    };
    const lastUser = [...history].reverse().find((m) => m.role === "user")?.content ?? "";
    const mode = req.task_type === "classify" ? "classify" : this.resolveMode(req, history.filter((m) => m.role === "user").slice(-3).map((m) => m.content).join("\n"), lastUser);
    const topic = (history.find((m) => m.role === "user")?.content ?? "").split("\n")[0];
    const chain = await fastestFirst(this.route(mode, this.cloudAllowed(req)));
    if (!chain.length) {
      // Said in the words the person sees (every app shows this text as it is). `no_model` lets a client show its
      // set-up card instead; the other case is a chat kept off the cloud on a hub whose only model is a cloud one.
      if (!this.available()) throw new StoreError(503, NO_MODEL, undefined, { no_model: true });
      throw new StoreError(503, ONLY_CLOUD);
    }
    // Store the user's turn now, so the chat is on every device (and in every list) while the reply is worked on.
    if (!req.messages?.length && mode !== "classify") {
      this.sessions.save(req.session_id, mode, history);
      // The switch as the sending device had it, so another device opening the chat shows the same.
      if (typeof req.think === "boolean") this.sessions.setThink(req.session_id, req.think);
    }
    // Only this turn's own word turns thinking on: a turn that says nothing of it (the Watch, a capture being filed)
    // answers at the usual speed even in a chat whose switch is on.
    const thinking = req.think === true && mode !== "classify";

    let ledger: Entity | null = null;
    if (mode === "troubleshoot") {
      ledger = openLedger(this.store, req.session_id, topic);
      // A message that says it worked is never also a failure, whatever else it says.
      if (!saysWorked(lastUser)) ledger = recordFailure(this.store, ledger, lastUser);
    }

    let summary = req.messages?.length ? null : stored?.summary ?? null;
    let summaryUpto = req.messages?.length ? 0 : stored?.summary_upto ?? 0;
    let pending: PendingApproval | undefined;
    // A mail the assistant wrote this turn for the owner to send: shown as a card under the reply, sent only from there.
    let proposal: string | undefined;
    // An instant action the assistant wrote this turn: shown as a card under the reply, saved to run only from there.
    let instantCard: string | undefined;
    const torrentCards: string[] = [];
    // Images a tool made this turn (generate_image): shown under the reply on every device.
    const replyImages: string[] = [];
    const modelImages: { note: string; images: string[] }[] = [];
    let lastErr: Error | null = null;
    // Filing a capture is background work: no web, no Machines tools but writing a History line, and no offline
    // reference (its tools are for chats).
    const turnOn: ModuleCheck = req.filing ? filingCheck(this.moduleOn)
      : req.no_web ? (id) => id !== "web" && this.moduleOn(id) : this.moduleOn;
    // A model shared with other people's hubs (the model gate) may be answering someone else right now: say so, so a
    // slower start is explained. Who it is stays private.
    const first = chain.find((b) => b.waiting);
    if (first && onEvent && mode !== "classify" && (await first.waiting!()) > 0) onEvent({ type: "status", text: "Waiting for the shared model" });
    for (const backend of chain) {
      if (backend.probe && !(await backend.probe())) { lastErr = new Error(`${backend.host ?? backend.name} is not answering`); console.error(`[ai] skipped ${backend.host ? logHost(backend.host) : backend.name}: not answering`); continue; }
      const cloud = !!backend.cloud;
      const tools = this.toolsFor(mode, backend);
      const memory = loadMemory(this.store, { cloud, allowWork: req.allow_work === true }, req.session_id, history.map((m) => ({ role: m.role, content: m.content })));
      let system = this.sharedSystem(memory, mode, tools, turnOn);
      if (clientSystem.length) system += `\n\n${clientSystem.join("\n\n")}`;
      const toolTokens = tools ? estimateTokens(JSON.stringify(toolSpecs(availableTools(this.cfg, undefined, turnOn)))) : 0;
      // The context note rides on the newest turn, and tool results need room inside the turn: both come off the
      // window, or a full window left tool results no room and they were cut to 800 characters.
      const noteTokens = estimateTokens(turnContext(memory, mode, new Date(), recentItems(history), req.session_id.startsWith("watch-") ? WATCH_NOTE : undefined));
      const budget = Math.max(2000, this.numCtx() - estimateTokens(system) - toolTokens - (summary ? estimateTokens(summary) : 0) - noteTokens - REPLY_RESERVE - (tools ? TOOL_RESULT_ROOM : 0));
      // Counted as sent: an approved turn carries up to 6000 characters of command output (turnText).
      const plan = planWindow(history.map((m, i) => ({ ...m, content: this.turnText(m, req.session_id, history[i - 1]) })), summaryUpto, budget);
      if (plan.needsSummary) {
        onEvent?.({ type: "status", text: "Condensing earlier messages" });
        summary = await this.summarize(req.session_id, backend, summary, history.slice(summaryUpto, plan.start), plan.start);
        summaryUpto = plan.start;
      }
      const start = Math.max(plan.start, summaryUpto);
      if (summary && start > 0) system += `\n\nEarlier in this conversation (summary; the turns themselves are no longer shown):\n${summary}`;

      const literals = this.privateLiterals();
      const emails = req.space === "work";
      let redactions = 0;
      let imagesLeft = cloud ? 0 : MAX_IMAGES_SENT;
      const window = history.slice(start);
      const convo: AiMessage[] = [];
      for (let i = window.length - 1; i >= 0; i--) {
        const m = window[i];
        const r = redact(this.turnText(m, req.session_id, history[start + i - 1]), literals, { emails });
        redactions += r.count;
        const imgs: string[] = [];
        for (const id of m.images ?? []) {
          if (imagesLeft <= 0) continue;
          const b64 = this.images.base64(id);
          if (b64) { imgs.push(b64); imagesLeft--; }
        }
        const dropped = (m.images?.length ?? 0) - imgs.length;
        convo.unshift({ role: m.role, content: r.text + (dropped > 0 ? `\n[${dropped} earlier image(s) not shown again]` : ""), ...(imgs.length ? { images: imgs } : {}) });
      }
      // The clock, ledger and host memory go on the newest user turn, so the system prompt stays cacheable.
      const newest = convo.map((m) => m.role).lastIndexOf("user");
      if (newest >= 0) convo[newest] = { ...convo[newest], content: `${turnContext(memory, mode, new Date(), recentItems(history), req.session_id.startsWith("watch-") ? WATCH_NOTE : undefined)}\n\n${convo[newest].content}` };
      const messages: AiMessage[] = [{ role: "system", content: system }, ...convo];
      const ctx: ToolContext = {
        sessionId: req.session_id, lastUser, ownerWords: req.store_as ?? lastUser, topic, store: this.store, cfg: this.cfg, owner: this.owner(), hosts: this.cfg.hostActions && this.moduleOn("homelab") ? this.hosts : null,
        turn: turnState,
        moduleOn: turnOn,
        filing: req.filing === true,
        // Work items never reach a cloud model, through memory or through what a tool returns.
        cloud,
        draft: (request) => this.voiceDraft(req.session_id, request, this.cloudAllowed(req)),
        onApproval: (a) => { pending = a; onEvent?.({ type: "approval", action: a }); },
        addImage: (id) => { if (!replyImages.includes(id)) replyImages.push(id); },
        saveImage: (b64) => this.images.save(b64),
        showModel: (note, imgs) => { modelImages.push({ note, images: imgs }); },
        drainModelImages: () => modelImages.splice(0),
        // Only a streaming iPhone that said it has photo library access can be asked for photos.
        ...(req.device?.photos && onEvent ? { askDevicePhotos: (count: number, sinceDays?: number) => this.askPhotos(count, sinceDays, onEvent) } : {}),
        userImages: imageIds,
        onStatus: (text) => onEvent?.({ type: "status", text }),
        // Only a chat with the owner answers an invitation (never a capture being filed), and only after their yes.
        ...(this.invitationAnswerer && !req.filing && !req.messages?.length ? { answerInvitation: this.invitationAnswerer } : {}),
        // Only a chat with the owner proposes a mail (never a capture being filed), checked against what they wrote.
        ...(this.mailProposer && !req.filing && !req.messages?.length ? {
          proposeMail: (input: Record<string, unknown>) => {
            if (proposal) throw new StoreError(409, "One mail per reply: this reply already has one for {{owner}} to send.");
            const r = this.mailProposer!(input, {
              sessionId: req.session_id,
              ownerText: history.filter((m) => m.role === "user").map((m) => m.content).join("\n"),
              photoIds: history.filter((m) => m.role === "user").flatMap((m) => m.images ?? []),
            });
            proposal = r.id;
            onEvent?.({ type: "mail_proposal", id: r.id });
            return r;
          },
        } : {}),
        // The same for an instant action: only a chat with the owner, never a capture being filed or an alert's chat.
        ...(!req.filing && !req.messages?.length ? {
          proposeInstantAction: (id: string) => {
            if (instantCard && instantCard !== id) throw new StoreError(409, "One instant action per reply: this reply already shows one for {{owner}} to save.");
            if (instantCard === id) return;
            instantCard = id;
            onEvent?.({ type: "instant_action", id });
          },
          instantActionShown: () => instantCard ?? null,
        } : {}),
        ...(this.torrents ? { torrents: this.torrents } : {}),
        // A torrent's card: only in a chat with the owner, never a capture being filed or an alert's chat.
        ...(this.torrents && !req.filing && !req.messages?.length ? {
          proposeTorrent: async (link: string) => {
            if (torrentCards.length >= TORRENT_CARDS_MAX) throw new StoreError(409, `At most ${TORRENT_CARDS_MAX} torrents per reply: show the rest in a later reply.`);
            const r = await this.torrents!.propose(link, { sessionId: req.session_id, ownerText: history.filter((m) => m.role === "user").map((m) => m.content).join("\n") });
            if ("id" in r) { torrentCards.push(r.id); onEvent?.({ type: "torrent_proposal", id: r.id }); }
            return r;
          },
        } : {}),
      };
      const t0 = Date.now();
      const actions: ToolAction[] = [];
      try {
        const result = await withThinking(thinking, async () => tools
          ? await this.toolLoop(backend, messages, ctx, onToken ?? (() => {}), onEvent, actions, mode === "troubleshoot")
          : onToken ? await backend.stream(messages, onToken) : await backend.chat(messages));
        const ms = Date.now() - t0;
        const styled = applyStyle(result.text, [...this.filterRules(), ...(SLEEP_ASKED.test(lastUser) ? [] : [UNASKED_BEDTIME])]);
        this.record({ session_id: req.session_id, task_type: mode, backend: backend.name, model: backend.model, redactions, usage: result.usage, ms, ok: true });
        // Module 2 pre-flight: a destructive command gets its block and a planned journal entry, once per reply; not
        // one that already ran in this turn (an approved change), which a "back up first" would follow after the fact.
        const pf = insertPreflight(styled.text, turnState.ran);
        const applied = [...styled.applied];
        if (pf.inserted && pf.match && !pending && this.moduleOn("homelab")) {
          const hosts = knownHosts(this.store);
          const host = hostsIn(pf.match.command, hosts)[0] ?? hostsIn(pf.text, hosts)[0] ?? hostsIn(history.map((m) => m.content).join("\n"), hosts)[0] ?? "unknown";
          recordPlanned(this.store, pf.match, host, req.session_id);
          applied.push(`preflight:${pf.match.rule.name}`);
        }
        let reply = pf.text;
        // A mail proposed in this reply: the reply says plainly that nothing is sent until the owner taps Send, and a
        // reply that says otherwise is set right (the model is told so; this is in case it did not listen).
        if (proposal && (!/(nothing|not)\b[^.]{0,20}\bsent|until you tap send/i.test(reply) || /\b(i('ve| have)?|i just|has been|was|it's been)\s+sent\b/i.test(reply))) {
          reply = `${reply.trimEnd()}\n\n${MAIL_NOT_SENT}`;
        }
        // An instant action written in this reply and not saved to run (only the owner's slide on its card does that):
        // the reply says so plainly, and one that says it was saved, approved or ran is set right.
        if (instantCard && !instantApproved(this.store.get(instantCard)?.fields ?? {}) && (!SAYS_NOT_YET.test(reply) || SAYS_DONE.test(reply))) {
          reply = `${reply.trimEnd()}\n\n${INSTANT_NOT_APPROVED}`;
        }
        // A reply about machines that still asks for an approval nothing holds, after the check in the tool loop: said
        // plainly, so the owner does not look for a card that is not there (2026-12-09, "You didn't show me any command").
        if (!pending && this.moduleOn("homelab") && !this.hosts.pendingFor(req.session_id) && ASKS_APPROVAL.test(reply)
          && (mode === "troubleshoot" || !!approveId || actions.some((a) => a.tool === "run_command"))) {
          reply = `${reply.trimEnd()}\n\n${NOTHING_WAITING}`;
        }
        // Torrents shown in this reply: the reply says plainly that nothing downloads before the owner's Start, and one
        // that says a torrent started is set right.
        if (torrentCards.length && (!SAYS_NOT_STARTED.test(reply) || SAYS_STARTED.test(reply))) {
          reply = `${reply.trimEnd()}\n\n${TORRENT_TEXTS.replyNote}`;
        }
        // Module 2: once the owner says it worked, the commands that fixed it go to Snippets on their own.
        const saved = !pending && this.moduleOn("homelab") && saysWorked(lastUser) ? this.harvest(req.session_id, topic, history) : [];
        if (saved.length) reply += `\n\nSaved to Snippets: ${saved.map((s) => String(s.fields.title)).join("; ")}.`;
        // The automatic "tried" line is for steps handed to the owner. Commands the hub ran itself, or one waiting for approval,
        // are not theirs to try; the model records those results with ledger_update.
        if (ledger && !pending && !actions.some((a) => a.tool === "run_command" || a.tool === "approve_command") && !approveId && (/```/.test(reply) || countNumberedSteps(reply) >= 1)) ledger = appendPending(this.store, ledger, reply);
        // The owner says it worked: the ledger closes and the chat is a plain one again (only the web had a Close
        // button). A later failure in it opens a new ledger that starts from what this one ruled out.
        if (ledger && !pending && saysWorked(lastUser)) ledger = this.store.patch(ledger.id, { open: false });
        if (mode !== "classify") {
          // Cancel tapped while this reply still streamed: the action says so, and the chat must too.
          const pendingStatus = pending ? (this.hosts.get(pending.id)?.status ?? "pending") : undefined;
          const answer: StoredMessage = { role: "assistant", content: reply, at: nowIso(), ...(replyImages.length ? { images: [...replyImages] } : {}), ...(actions.length ? { actions } : {}), ...(pending ? { approval: { action_id: pending.id, host: pending.host, command: pending.command, status: pendingStatus } } : {}), ...(proposal ? { mail_proposal: { id: proposal } } : {}), ...(instantCard ? { instant_action: { id: instantCard } } : {}), ...(torrentCards.length ? { torrent_proposals: this.torrents!.chatCards(torrentCards) } : {}) };
          this.sessions.save(req.session_id, mode, [...kept(history), answer], req.messages?.length ? {} : { startedAt });
        }
        // Module 5: a reply with three or more numbered steps is offered as a procedure (rules only, never a second model call).
        let procedureId: string | undefined;
        if ((mode === "troubleshoot" || mode === "plan") && !pending && countNumberedSteps(reply) >= 3) {
          try {
            const parsed = splitSteps(reply);
            if (parsed.steps.length >= 3) procedureId = createProcedure(this.store, parsed, { title: (topic.trim() || parsed.title).slice(0, 120), source_session: req.session_id }).id;
          } catch (e) { console.error(`[ai] procedure from reply skipped: ${errCode(e)}`); }
        }
        return {
          reply, model: backend.model, backend: backend.name, redactions, rules_applied: applied, session_id: req.session_id, mode,
          ...(ledger ? { ledger_id: ledger.id } : {}), ...(procedureId ? { procedure_id: procedureId } : {}), ...(actions.length ? { actions } : {}),
          ...(pending ? { pending_action: pending } : {}), ...(imageIds.length ? { images: imageIds } : {}),
          ...(replyImages.length ? { reply_images: [...replyImages] } : {}),
          ...(proposal ? { mail_proposal: { id: proposal } } : {}),
          ...(instantCard ? { instant_action: { id: instantCard } } : {}),
          ...(torrentCards.length ? { torrent_proposals: this.torrents!.chatCards(torrentCards) } : {}),
        };
      } catch (e) {
        lastErr = e as Error;
        this.record({ session_id: req.session_id, task_type: mode, backend: backend.name, model: backend.model, redactions, ms: Date.now() - t0, ok: false, error: lastErr.message.slice(0, 500) });
        console.error(`[ai] ${backend.name} failed: ${errCode(lastErr)}`);
        // Tools already changed things in this attempt (a note saved, a task made): running the whole turn again on
        // the next model would do them twice. The reply says what was done; the caller sees the actions.
        const wrote = actions.filter((a) => a.ok && a.writes);
        if (wrote.length) {
          const named = wrote.flatMap((a) => (a.items ?? []).map((i) => String(i.title ?? "")).filter(Boolean));
          let reply = `Done before the model stopped answering: ${(named.length ? named : wrote.map((a) => a.tool)).join(", ")}. The rest of the reply did not come; ask again for anything missing.`;
          // An instant action it wrote keeps its card, and says it is not saved to run.
          const card = { ...(instantCard ? { instant_action: { id: instantCard } } : {}), ...(torrentCards.length ? { torrent_proposals: this.torrents!.chatCards(torrentCards) } : {}) };
          if (instantCard && !instantApproved(this.store.get(instantCard)?.fields ?? {})) reply += `\n\n${INSTANT_NOT_APPROVED}`;
          if (torrentCards.length) reply += `\n\n${TORRENT_TEXTS.replyNote}`;
          if (mode !== "classify") this.sessions.save(req.session_id, mode, [...kept(history), { role: "assistant", content: reply, at: nowIso(), actions, ...card }]);
          return { reply, model: backend.model, backend: backend.name, redactions, rules_applied: [], session_id: req.session_id, mode, actions, ...card };
        }
      }
    }
    // Keep the user's turn even when no model answered, so it is not lost and shows on every device.
    if (!req.messages?.length && mode !== "classify") this.sessions.save(req.session_id, mode, history);
    const tried = chain.map((b) => b.name).join(", ");
    throw new StoreError(503, `The assistant could not get a reply: no model answered (tried ${tried}). Try again in a few minutes.`, lastErr?.message);
  }

  /** Classifier: shared rules first, then the local model with a strict JSON instruction. */
  async classify(text: string, timeoutMs = this.cfg.classifyTimeoutMs): Promise<ClassifyResult> {
    const ruled: ClassifyResult = { ...classifyCapture(text), via: "rules" };
    if (ruled.kind !== "none") return ruled;
    const chain = this.route("classify", false);
    if (!chain.length) return { ...ruled, via: "unavailable" };
    const backend = chain[0];
    const t0 = Date.now();
    const messages: AiMessage[] = [{ role: "system", content: CLASSIFY_SYSTEM }, { role: "user", content: redact(text, this.privateLiterals()).text }];
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(new Error("classify timeout")), timeoutMs);
      let result;
      try { result = await backend.chat(messages, { json: true, signal: ctl.signal }); } finally { clearTimeout(timer); }
      this.record({ task_type: "classify", backend: backend.name, model: backend.model, redactions: 0, usage: result.usage, ms: Date.now() - t0, ok: true });
      const raw = result.text.replace(/```(?:json)?/g, "").trim();
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start < 0 || end < 0) return { ...ruled, via: "model" };
      const obj = JSON.parse(raw.slice(start, end + 1)) as { kind?: string; fields?: Record<string, unknown> };
      const kind = ["task", "note", "reminder", "log", "fact", "none"].includes(obj.kind ?? "") ? (obj.kind as any) : "none";
      return { kind, fields: obj.fields && typeof obj.fields === "object" ? obj.fields : {}, via: "model" };
    } catch (e) {
      this.record({ task_type: "classify", backend: backend.name, model: backend.model, redactions: 0, ms: Date.now() - t0, ok: false, error: (e as Error).message.slice(0, 500) });
      return { ...ruled, via: "unavailable" };
    }
  }

  /**
   * One model call with a strict JSON instruction and no session side effects (used by the session close).
   * Returns the raw text, or null when no backend answered.
   */
  async completeJson(sessionId: string, system: string, user: string, opts: { allow_cloud?: boolean; signal?: AbortSignal; json?: boolean; onGaveWay?: () => void } = {}): Promise<string | null> {
    const chain = this.route("general", this.cloudAllowed(opts));
    const literals = this.privateLiterals();
    for (const backend of chain) {
      if (opts.signal?.aborted) return null;
      if (backend.probe && !(await backend.probe())) { console.error(`[ai] skipped ${backend.host ? logHost(backend.host) : backend.name}: not answering`); continue; }
      const messages: AiMessage[] = [{ role: "system", content: system }, { role: "user", content: redact(user, literals).text }];
      const t0 = Date.now();
      try {
        const result = await backend.chat(messages, { json: opts.json !== false, ...(opts.signal ? { signal: opts.signal } : {}) });
        this.record({ session_id: sessionId, task_type: "general", backend: backend.name, model: backend.model, redactions: 0, usage: result.usage, ms: Date.now() - t0, ok: true });
        return result.text;
      } catch (e) {
        // Background work stopped for a chat: a pause, not a failure, so neither the log nor the call stats count it.
        if (opts.signal?.aborted) return null;
        if (e instanceof GaveWayError) { opts.onGaveWay?.(); return null; }
        this.record({ session_id: sessionId, task_type: "general", backend: backend.name, model: backend.model, redactions: 0, ms: Date.now() - t0, ok: false, error: (e as Error).message.slice(0, 500) });
        console.error(`[ai] ${backend.name} failed: ${errCode(e)}`);
      }
    }
    return null;
  }

  /**
   * One plain-text draft with no session side effects (draft_in_my_voice). Tries the `draft` route first
   * (the adapter, the user's own voice, then the local model), then the general route. `system` is built per
   * backend so the caller can drop private facts before a cloud call. The style filter runs on the result.
   * Returns null when no backend answered.
   */
  async draft(sessionId: string, system: (cloud: boolean) => string, user: string, opts: { allow_cloud?: boolean } = {}): Promise<{ text: string; backend: Backend["name"]; model: string } | null> {
    const chain: Backend[] = [];
    for (const b of [...this.route("draft", false), ...this.route("general", this.cloudAllowed(opts))]) if (!chain.includes(b)) chain.push(b);
    const literals = this.privateLiterals();
    for (const backend of chain) {
      if (backend.probe && !(await backend.probe())) { console.error(`[ai] skipped ${backend.host ? logHost(backend.host) : backend.name}: not answering`); continue; }
      const cloud = !!backend.cloud;
      const messages: AiMessage[] = [{ role: "system", content: system(cloud) }, { role: "user", content: redact(user, literals).text }];
      const t0 = Date.now();
      try {
        const result = await backend.chat(messages);
        this.record({ session_id: sessionId, task_type: "draft", backend: backend.name, model: backend.model, redactions: 0, usage: result.usage, ms: Date.now() - t0, ok: true });
        return { text: applyStyle(result.text, this.filterRules()).text, backend: backend.name, model: backend.model };
      } catch (e) {
        this.record({ session_id: sessionId, task_type: "draft", backend: backend.name, model: backend.model, redactions: 0, ms: Date.now() - t0, ok: false, error: (e as Error).message.slice(0, 500) });
        console.error(`[ai] ${backend.name} failed: ${errCode(e)}`);
      }
    }
    return null;
  }

  /** Summarize a session into the project's resume card. */
  async resumeCard(projectId: string, sessionId: string, opts: { allow_cloud?: boolean } = {}): Promise<Entity> {
    const project = this.store.get(projectId);
    if (!project || project.kind !== "project") throw new StoreError(404, "project not found");
    const session = this.getSession(sessionId);
    if (!session) throw new StoreError(404, "session not found");
    const ledger = this.store.list({ kind: "ledger", where: { session_id: sessionId } })[0] ?? null;
    const transcript = session.messages.map((m) => `${m.role}: ${m.content}`).join("\n").slice(-12000);
    const ledgerText = ledger ? JSON.stringify({ tried: ledger.fields.tried, ruled_out: ledger.fields.ruled_out, confirmed: ledger.fields.confirmed }) : "none";
    const ask: AiMessage = {
      role: "user",
      content: `Summarize this work session on project "${project.fields.name}" into a resume card in under 200 words with exactly these three headings: "Where I left off", "What to do next", "Open questions". Plain markdown, no preamble.\n\nDefinition of done: ${project.fields.definition_of_done}\n\nLedger: ${ledgerText}\n\nTranscript:\n${transcript}`,
    };
    // One plain completion with no tools: as a chat it was offered every tool, and a card line like "Changed the fan
    // curve" set off the "you said you changed something, make the call" check, so the model made a task and the
    // card came out empty.
    const out = await this.completeJson(`${sessionId}:resume`, "You write short resume cards for {{owner}}'s projects. Plain markdown only.", ask.content, { allow_cloud: opts.allow_cloud, json: false });
    if (!out?.trim()) throw new StoreError(503, "no model answered for the resume card");
    return this.store.patch(projectId, { resume_card: applyStyle(out.trim(), this.filterRules()).text });
  }

  /** What /ai/memory returns: the rows that would be injected for the given policy. */
  memory(opts: { cloud?: boolean; allowWork?: boolean } = {}): { facts: Entity[]; rules: Entity[] } {
    const m = loadMemory(this.store, { cloud: opts.cloud === true, allowWork: opts.allowWork === true });
    return { facts: m.facts, rules: m.rules };
  }
}
