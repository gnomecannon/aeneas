import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INSTANT_TEXTS, barActionId, type Entity, type InstantHost } from "@everythingapp/shared";
import {
  INSTANT_COLOR_LABELS, INSTANT_ICON_LABELS, INSTANT_UI, actionBarIds, barPlaceLabel, draftTimeout, instantApproveBody, instantCardFace,
  instantDraftFrom, instantDraftPatch, instantDraftProblems, instantFieldsOf, instantLastRunLine, instantNeedsLine, instantPressFace,
  instantWhere, liveActionIds, plainLines, type InstantDraft,
} from "./instantActions";
import { linkFor, kindLabel } from "./links";

const HOSTS: InstantHost[] = [
  { name: "nas", os: "linux", local: false, via: "ssh nas", shells: ["default", "bash", "python"] },
  { name: "desk-pc", os: "windows", local: false, via: "ssh desk-pc", shells: ["default", "python"] },
  { name: "server", os: "macos", local: true, via: "this machine", shells: ["default", "bash", "python"] },
];
const good: InstantDraft = { title: "Restart the web server", host: "nas", shell: "default", command: "systemctl restart nginx", asRoot: false, sudoItem: "", timeout: "600", rollback: "", icon: "restart", color: "accent" };
const problems = (o: Partial<InstantDraft>, hosts: InstantHost[] | null = HOSTS) => instantDraftProblems({ ...good, ...o }, hosts);

const entity = (fields: Record<string, unknown>, o: Partial<Entity> = {}): Entity => ({
  id: "0f8b5c1e-3a4d-4e2f-9b1a-7c6d5e4f3a2b", kind: "instant_action", space: "personal", created_at: "2026-12-05T10:00:00.000Z", updated_at: "2026-12-05T10:00:00.000Z",
  deleted_at: null, fields: { title: "Restart web", host: "nas", command: "systemctl restart nginx", ...fields }, field_ts: {}, ...o,
} as Entity);

describe("instant actions: the editor's checks", () => {
  it("passes a whole, plain action", () => {
    expect(problems({})).toEqual({});
    expect(problems({ host: "NAS ", shell: "bash" })).toEqual({});
    expect(problems({ command: "curl -H 'Authorization: Bearer {{secret:Web/token}}' https://nas.lan/api/restart", timeout: "5" })).toEqual({});
  });

  it("says what is missing or too long, in plain words", () => {
    expect(problems({ title: "  " }).title).toBe("Give it a title.");
    expect(problems({ title: "x".repeat(61) }).title).toBe("The title is longer than 60 characters.");
    expect(problems({ host: "" }).host).toBe("Choose a machine.");
    expect(problems({ host: "my nas" }).host).toBe("A machine's name has no spaces.");
    expect(problems({ command: " \n " }).command).toBe("The command is empty.");
    expect(problems({ command: "x".repeat(16_001) }).command).toBe("The command is longer than 16,000 characters.");
    expect(problems({ rollback: "y".repeat(2001) }).rollback).toBe("The rollback is longer than 2,000 characters.");
    for (const t of ["4", "3601", "60.5", "ten", ""]) expect(problems({ timeout: t }).timeout, t).toBe("The time limit is a whole number of seconds from 5 to 3600.");
    expect(draftTimeout(" 120 ")).toBe(120);
  });

  it("refuses with the hub's own words what a command may not hold: control characters, hidden ones, secrets typed in", () => {
    expect(problems({ command: "echo \u0007" }).command).toBe("The command has a control character (U+0007). Only line breaks and tabs may be in it.");
    expect(problems({ command: "rm -rf /tmp/x‮" }).command).toBe("The command has a character that does not show (U+202E) and can hide what it says. Take it out.");
    expect(problems({ command: "export AWS_KEY=AKIAABCDEFGHIJKLMNOP" }).command).toBe("The command holds what looks like an AWS access key. Keep it in your password manager and write {{secret:Name}} in its place.");
    // Put together here, so no line of the sources holds a whole token shape (the release scanner looks for them).
    const token = ["ghp", "abcdefghijklmnopqrstuvwxyz0123"].join("_");
    expect(problems({ rollback: `gh auth login --with-token ${token}` }).rollback).toContain("The rollback holds what looks like a GitHub token.");
    expect(problems({ title: "Two\nlines" }).title).toBe("The title has a line break or control character (U+000A). Keep it to one line.");
  });

  it("knows the machines and the shells each one's OS offers, and leaves both to the hub while it cannot ask", () => {
    expect(problems({ host: "garage" }).host).toBe("garage is not in Machines. Choose one of your machines.");
    expect(problems({ host: "desk-pc", shell: "bash" }).shell).toBe("Bash does not run on desk-pc. Choose PowerShell or Python.");
    expect(problems({ host: "server", shell: "python" }).shell).toBeUndefined();
    expect(problems({ host: "garage", shell: "bash" }, null)).toEqual({});
  });

  it("saves what is shown: the machine lowercased, plain line ends, the time limit as seconds, an empty rollback as none", () => {
    const d: InstantDraft = { ...good, host: " NAS ", command: "a\r\nb\rc", timeout: "90", rollback: "  " };
    expect(instantFieldsOf(d)).toEqual({ title: "Restart the web server", host: "nas", shell: "default", command: "a\nb\nc", timeout_s: 90, rollback: "", icon: "restart", color: "accent" });
    expect(plainLines("x\r\ny")).toBe("x\ny");
    expect(instantApproveBody(good, true)).toEqual({ fields: instantFieldsOf(good), create: true });
    expect(instantApproveBody(good, false)).toEqual({ fields: instantFieldsOf(good) });
  });

  it("Save as draft writes only what changed, as the owner, never the hub's own fields", () => {
    expect(instantDraftPatch(good, null)).toEqual({ ...instantFieldsOf(good), source: "owner" });
    const stored = { ...instantFieldsOf(good), source: "assistant", approved_at: "2026-12-05T10:00:00.000Z", risk: "medium", last_run: { id: "r1" } };
    expect(instantDraftPatch(good, stored)).toBeNull();
    expect(instantDraftPatch({ ...good, command: "systemctl reload nginx" }, stored)).toEqual({ command: "systemctl reload nginx", source: "owner" });
    expect(instantDraftPatch({ ...good, title: "Reload" }, stored)).toEqual({ title: "Reload", source: "owner" });
  });

  it("runs as root only on Linux and macOS with Bash or Python; the sudo password item is saved trimmed, and turned off as off and empty", () => {
    expect(problems({ asRoot: true, shell: "bash", sudoItem: "Storage sudo" })).toEqual({});
    expect(problems({ host: "server", asRoot: true, shell: "python" })).toEqual({});
    expect(problems({ asRoot: true, shell: "default" }).asRoot).toBe("Run as root runs Bash or Python. Choose one of them as the shell.");
    expect(problems({ host: "desk-pc", asRoot: true, shell: "python" }).asRoot).toMatch(/^Run as root is for Linux and Mac machines\. On Windows/);
    expect(problems({ asRoot: true, shell: "bash", sudoItem: "x".repeat(201) }).sudoItem).toBe("The sudo password item's name is longer than 200 characters.");
    expect(problems({ asRoot: true, shell: "bash", sudoItem: "a\u200bb" }).sudoItem).toBeTruthy();
    // Off, the item is not looked at.
    expect(problems({ sudoItem: "x".repeat(201) })).toEqual({});
    const root: InstantDraft = { ...good, shell: "bash", asRoot: true, sudoItem: "  Storage sudo  " };
    expect(instantFieldsOf(root)).toMatchObject({ shell: "bash", as_root: true, sudo_item: "Storage sudo" });
    expect(instantFieldsOf({ ...root, sudoItem: " " })).not.toHaveProperty("sudo_item");
    expect(instantFieldsOf(good)).not.toHaveProperty("as_root");
    const stored = { ...instantFieldsOf(root), source: "owner" };
    expect(instantDraftPatch(root, stored)).toBeNull();
    expect(instantDraftPatch({ ...root, sudoItem: "Other sudo" }, stored)).toEqual({ sudo_item: "Other sudo", source: "owner" });
    expect(instantDraftPatch({ ...root, asRoot: false, sudoItem: "" }, stored)).toEqual({ as_root: false, sudo_item: "", source: "owner" });
  });

  it("starts from an action as stored, or a new one on a machine", () => {
    expect(instantDraftFrom(null, "NAS")).toEqual({ title: "", host: "nas", shell: "default", command: "", asRoot: false, sudoItem: "", timeout: "600", rollback: "", icon: "bolt", color: "accent" });
    expect(instantDraftFrom({ title: "T", host: "nas", command: "id -u", shell: "bash", as_root: true, sudo_item: " Storage sudo " })).toMatchObject({ asRoot: true, sudoItem: "Storage sudo" });
    expect(instantDraftFrom({ title: "T", host: "nas", command: "id -u", shell: "bash", sudo_item: "Storage sudo" })).toMatchObject({ asRoot: false, sudoItem: "" });
    expect(instantDraftFrom({ title: "T", host: "nas", command: "uptime", shell: "bash", timeout_s: 30, icon: "nope", color: "ok" })).toMatchObject({ shell: "bash", timeout: "30", icon: "bolt", color: "ok" });
  });
});

describe("instant actions: the assistant's card", () => {
  it("is loading until the action is here, gone once deleted, the save slide while not saved, and saved after", () => {
    expect(instantCardFace(undefined)).toEqual({ state: "loading", line: INSTANT_UI.loading });
    expect(instantCardFace(null)).toEqual({ state: "gone", line: "This instant action was deleted." });
    expect(instantCardFace(entity({}, { deleted_at: "2026-12-05T11:00:00.000Z" })).state).toBe("gone");
    expect(instantCardFace(entity({}, { kind: "note" })).state).toBe("gone");
    expect(instantCardFace(entity({ command: "" })).state).toBe("gone");
    const draft = instantCardFace(entity({ source: "assistant" }));
    expect(draft.state).toBe("draft");
    expect(draft.line).toBe("The assistant wrote this. Read it before you save it.");
    // A device or the assistant writing approved_at on its own is put back by the hub; the card goes by the hub's copy.
    const saved = instantCardFace(entity({ approved_at: "2026-12-05T10:05:00.000Z", approved_on: "Robin's phone" }));
    expect(saved.state).toBe("saved");
    expect(saved.line).toBe("Saved. Run it from Tech, Instant actions.");
  });

  it("is drawn under the reply that carries it, streamed or stored, and only the slide saves it", () => {
    const src = fs.readFileSync(path.join(__dirname, "../views/Assistant.tsx"), "utf8");
    expect(src).toContain('ev.event === "instant_action"');
    expect(src).toContain("{m.role === \"assistant\" && m.instant_action?.id && <InstantActionCard id={m.instant_action.id} />}");
    expect(src).toContain("instant_action: { id: m.instant_action.id }");
    const card = src.slice(src.indexOf("export function InstantActionCard("), src.indexOf("function ApprovalCard("));
    expect(card).toContain("<SlideToRun onRun={save} danger={high} texts={SAVE_SLIDE} />");
    expect(card).toContain("<AddToBar id={id} />");
    expect(card).not.toContain("instantRun");
  });
});

describe("instant actions: what a press came to", () => {
  const r = { id: "r2", action_id: "a", host: "nas", state: "running" as const, started_at: "2026-12-05T10:00:00.000Z", exit_code: null, timed_out: false, journal_id: "j" };
  it("follows a run, puts the save slide first, says the hub's words, or after a lost answer offers the slide or asks again", () => {
    expect(instantPressFace({ kind: "run", run: r })).toEqual({ run: r });
    expect(instantPressFace({ kind: "run", run: r, already: true })).toEqual({ run: r, note: "It was running already. This is that run." });
    expect(instantPressFace({ kind: "run", run: r, followed: true }).note).toBe(INSTANT_UI.followed);
    expect(instantPressFace({ kind: "needs_approval", reason: "changed", error: "x" })).toEqual({ needs: "changed" });
    expect(instantPressFace({ kind: "refused", status: 422, error: "nas is not in Machines." })).toEqual({ error: "nas is not in Machines." });
    expect(instantPressFace({ kind: "lost" })).toEqual({ note: INSTANT_UI.lost });
    expect(instantPressFace({ kind: "unknown", error: "Failed to fetch" })).toEqual({ note: INSTANT_UI.unknown, ask: true });
    expect(instantNeedsLine(null)).toBe(INSTANT_TEXTS.needsApproval.never);
    expect(instantNeedsLine("machine_changed")).toBe("Its machine changed in Machines since it was saved. Read the command, then slide up to save it again.");
  });

  it("lines: where it runs and how its last run went", () => {
    expect(instantWhere({ host: "desk-pc", shell: "default", timeout_s: 90 }, "windows")).toBe("desk-pc, PowerShell, 1 minute and 30 seconds");
    expect(instantLastRunLine({ host: "nas", timeout_s: 600 })).toBe("Not run yet.");
    expect(instantLastRunLine({ host: "nas", timeout_s: 600, last_run: { id: "r", at: "x", state: "failed", exit_code: 255 } })).toBe("Could not reach nas.");
    expect(instantLastRunLine({ host: "nas", timeout_s: 600, last_run: { id: "r", at: "x", state: "failed", exit_code: 255, local: true } })).toBe("Failed with exit code 255.");
    expect(instantLastRunLine({ host: "nas", timeout_s: 600, last_run: { id: "r", at: "x", state: "done", exit_code: 0, ms: 2100 } })).toBe("Done in 2.1 s.");
  });
});

describe("instant actions: their places in the bottom bar", () => {
  const a = entity({ title: "Restart web" });
  const b = entity({ title: "Backup now" }, { id: "1a2b3c4d-0000-4000-8000-000000000002" });
  const gone = entity({ title: "Old" }, { id: "1a2b3c4d-0000-4000-8000-000000000003", deleted_at: "2026-12-05T11:00:00.000Z" });
  const broken = entity({ command: "" }, { id: "1a2b3c4d-0000-4000-8000-000000000004" });

  it("draws an action while it is there, Machines is on and the hub runs commands", () => {
    expect(liveActionIds([a, b, gone, broken], true)).toEqual([a.id, b.id]);
    expect(liveActionIds([a, b], false)).toEqual([]);
  });

  it("names a place by the action's title, and one whose action is gone as Deleted instant action", () => {
    const titles = new Map([[a.id, "Restart web"]]);
    const screen = (id: string) => (id === "ops" ? "Overview" : id);
    expect(barPlaceLabel(barActionId(a.id), screen, titles)).toBe("Restart web");
    expect(barPlaceLabel(barActionId(gone.id), screen, titles)).toBe("Deleted instant action");
    expect(barPlaceLabel("ops", screen, titles)).toBe("Overview");
  });

  it("offers the live actions to the bar's editor by title", () => {
    expect(actionBarIds([a, b, gone], liveActionIds([a, b, gone], true))).toEqual([barActionId(b.id), barActionId(a.id)]);
  });
});

describe("instant actions: words and links", () => {
  it("are plain: no dash used as a pause, no exclamation", () => {
    const texts = [
      ...Object.values(INSTANT_UI).map((v) => (typeof v === "function" ? (v as (...x: unknown[]) => string)("nas", "x") : v)),
      ...Object.values(INSTANT_ICON_LABELS), ...Object.values(INSTANT_COLOR_LABELS),
    ];
    for (const t of texts) expect(t, t).not.toMatch(/[\u2013\u2014!]/);
    const sources = ["../views/InstantActions.tsx", "../components/InstantActionSheet.tsx", "./instantActions.ts"].map((p) => fs.readFileSync(path.join(__dirname, p), "utf8"));
    for (const s of sources) expect(s).not.toMatch(/[\u2013\u2014]/);
  });

  it("a found action opens on its page", () => {
    expect(linkFor("instant_action", "abc")).toBe("#/actions/abc");
    expect(kindLabel("instant_action")).toBe("instant action");
  });
});
