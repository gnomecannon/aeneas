import { describe, expect, it, vi } from "vitest";
import type { InstantRun } from "@everythingapp/shared";
import { HubClient, INSTANT_CLOCK_SLACK_MS, INSTANT_WAIT_MS, runStartedAfterPress } from "./api";
import { followInstantRun } from "../lib/instantActions";

// Instant actions against a made-up hub (CONTRACT.md, Tech: instant actions): the routes the web calls, and the rule
// that a press is never sent twice. After a lost answer the client reads the newest run and follows it when it started
// after the press; only when the hub shows none is the slide offered again.

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const PRESSED = Date.parse("2026-12-05T10:00:00.000Z");
const at = (ms: number) => new Date(PRESSED + ms).toISOString();
const run = (o: Partial<InstantRun> = {}): InstantRun => ({
  id: "r2", action_id: "a1", host: "nas", state: "running", started_at: at(200), exit_code: null, timed_out: false, journal_id: "j2", ...o,
});

type Answer = Response | Error | ((url: string, init: RequestInit) => Response | Promise<Response>);
/** A hub answering each method and path (without its query) in turn, with every request it saw. */
function hub(answers: Record<string, Answer[]>) {
  const seen: { method: string; url: string; body?: unknown; signal?: AbortSignal | null }[] = [];
  const fetchImpl = vi.fn(async (u: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(u);
    const method = init.method ?? "GET";
    seen.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, signal: init.signal });
    const key = `${method} ${new URL(url).pathname}`;
    const next = answers[key]?.shift();
    if (!next) throw new Error(`no answer for ${key}`);
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url, init) : next;
  });
  const client = new HubClient({ hubUrl: "http://hub.test", token: "t" }, fetchImpl as unknown as typeof fetch);
  const posts = () => seen.filter((s) => s.method === "POST" && s.url.endsWith("/run")).length;
  return { client, seen, posts };
}
const RUN = "POST /instant-actions/a1/run";
const RUNS = "GET /instant-actions/a1/runs";
const lostNetwork = () => new TypeError("Failed to fetch");
const timedOut = () => new DOMException("The operation timed out.", "TimeoutError");

describe("instant actions: the hub's routes", () => {
  it("lists the machines, saves with the slide (create for a new one), takes a save back, and reads runs", async () => {
    const action = { id: "a1", kind: "instant_action", fields: { title: "Restart web" } };
    const h = hub({
      "GET /instant-actions/hosts": [json(200, { hosts: [{ name: "nas", os: "linux", local: false, via: "ssh nas", shells: ["default", "bash", "python"] }] })],
      "POST /instant-actions/a1/approve": [json(200, { action })],
      "POST /instant-actions/a1/unapprove": [json(200, { action })],
      [RUNS]: [json(200, { runs: [run()] })],
      "GET /instant-actions/a1/runs/r2": [json(200, { run: run({ state: "done", output: "ok" }) })],
    });
    expect((await h.client.instantHosts()).hosts[0].shells).toEqual(["default", "bash", "python"]);
    const fields = { title: "Restart web", host: "nas", shell: "default" as const, command: "systemctl restart web", timeout_s: 600, rollback: "", icon: "restart" as const, color: "accent" as const };
    await h.client.instantApprove("a1", { fields, create: true });
    expect(h.seen[1].body).toEqual({ fields, create: true });
    await h.client.instantUnapprove("a1");
    await h.client.instantRuns("a1", 99);
    expect(h.seen[3].url).toBe("http://hub.test/instant-actions/a1/runs?limit=50");
    expect((await h.client.instantRunOne("a1", "r2", 45)).run.output).toBe("ok");
    expect(h.seen[4].url).toBe("http://hub.test/instant-actions/a1/runs/r2?wait=20");
    // The press and the follow have a time limit of their own: 30 seconds, past the hub's 15 and 20.
    expect(INSTANT_WAIT_MS).toBe(30_000);
    expect(h.seen[4].signal).toBeTruthy();
  });

  it("a press sends its request id once and answers with the run (ended within 15 s, or still running)", async () => {
    const h = hub({ [RUN]: [json(200, { run: run({ state: "done", exit_code: 0, ms: 2100 }) })] });
    const p = await h.client.instantPress("a1", { requestId: "q1", pressedAt: PRESSED });
    expect(p).toEqual({ kind: "run", run: run({ state: "done", exit_code: 0, ms: 2100 }) });
    expect(h.seen[0].body).toEqual({ request_id: "q1" });
    const h2 = hub({ [RUN]: [json(202, { run: run() })] });
    expect(await h2.client.instantPress("a1", { requestId: "q2", pressedAt: PRESSED })).toEqual({ kind: "run", run: run() });
  });

  it("not saved for running, or changed since: the hub's reason, and nothing else is asked", async () => {
    for (const reason of ["never", "changed", "machine_changed"] as const) {
      const h = hub({ [RUN]: [json(409, { error: "Save it with the slide first.", needs_approval: true, reason })] });
      expect(await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED })).toEqual({ kind: "needs_approval", reason, error: "Save it with the slide first." });
      expect(h.seen).toHaveLength(1);
    }
    // A reason this build does not know reads as never saved.
    const h = hub({ [RUN]: [json(409, { error: "x", needs_approval: true, reason: "newer" })] });
    expect(await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED })).toMatchObject({ kind: "needs_approval", reason: "never" });
  });

  it("one at a time: a run already going is followed, not started again", async () => {
    const h = hub({ [RUN]: [json(409, { error: "It is running already.", run: run({ id: "r1", started_at: at(-5000) }) })] });
    expect(await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED })).toEqual({ kind: "run", run: run({ id: "r1", started_at: at(-5000) }), already: true });
    expect(h.posts()).toBe(1);
  });

  it("other refusals say the hub's words: commands off, an unknown machine, a deleted action", async () => {
    const cases: [number, string][] = [[409, "Commands on machines are off on this hub."], [422, "nas is not in Machines."], [404, "not found"]];
    for (const [status, error] of cases) {
      const h = hub({ [RUN]: [json(status, { error })] });
      expect(await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED })).toEqual({ kind: "refused", status, error });
      expect(h.seen).toHaveLength(1);
    }
  });
});

describe("instant actions: a lost answer is never sent again", () => {
  it("follows the run the press started when the answer was lost on the way (network, time limit, a gateway)", async () => {
    for (const lost of [lostNetwork(), timedOut(), json(504, {}), json(502, { error: "bad gateway" }), json(503, {})]) {
      const h = hub({ [RUN]: [lost], [RUNS]: [json(200, { runs: [run()] })] });
      const p = await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED, before: "r1" });
      expect(p).toEqual({ kind: "run", run: run(), followed: true });
      expect(h.posts()).toBe(1);
      expect(h.seen[1].url).toBe("http://hub.test/instant-actions/a1/runs?limit=1");
    }
  });

  it("offers the slide again only when the hub shows no run since the press", async () => {
    // The newest run is the one known before the press, or one from well before it, or there is none at all.
    for (const runs of [[run({ id: "r1", started_at: at(1000) })], [run({ id: "r0", started_at: at(-INSTANT_CLOCK_SLACK_MS - 1) })], []]) {
      const h = hub({ [RUN]: [lostNetwork()], [RUNS]: [json(200, { runs })] });
      expect(await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED, before: "r1" })).toEqual({ kind: "lost" });
      expect(h.posts()).toBe(1);
    }
  });

  it("asks again, and runs nothing, when even the read of the runs fails; asking again can then find the run", async () => {
    const h = hub({ [RUN]: [lostNetwork()], [RUNS]: [lostNetwork(), json(200, { runs: [run()] })] });
    const p = await h.client.instantPress("a1", { requestId: "q", pressedAt: PRESSED, before: "r1" });
    expect(p.kind).toBe("unknown");
    const again = await h.client.instantAfterLost("a1", { pressedAt: PRESSED, before: "r1" });
    expect(again).toEqual({ kind: "run", run: run(), followed: true });
    expect(h.posts()).toBe(1);
  });

  it("a run counts as the press's own when it is not the one known before and started no earlier, give or take the clocks", () => {
    expect(runStartedAfterPress({ id: "r2", started_at: at(100) }, PRESSED, "r1")).toBe(true);
    expect(runStartedAfterPress({ id: "r1", started_at: at(100) }, PRESSED, "r1")).toBe(false);
    // The hub's clock a little behind this device's.
    expect(runStartedAfterPress({ id: "r2", started_at: at(-30_000) }, PRESSED, null)).toBe(true);
    expect(runStartedAfterPress({ id: "r2", started_at: at(-INSTANT_CLOCK_SLACK_MS - 1000) }, PRESSED, null)).toBe(false);
    expect(runStartedAfterPress({ id: "r2", started_at: "not a time" }, PRESSED, null)).toBe(false);
  });
});

describe("instant actions: following a run", () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };

  it("asks again with wait=20 while it runs, then ends with the finished run and its output", async () => {
    sleeps.length = 0;
    const answers = [run({ output: "step 1\n" }), run({ output: "step 1\nstep 2\n" }), run({ state: "done", exit_code: 0, ms: 41_000, output: "step 1\nstep 2\ndone\n" })];
    const instantRunOne = vi.fn(async (_a: string, _r: string, wait?: number) => { expect(wait).toBe(20); return { run: answers.shift()! }; });
    const seen: string[] = [];
    const last = await followInstantRun({ instantRunOne } as never, "a1", "r2", { onRun: (r) => seen.push(r.output ?? ""), sleep });
    expect(last?.state).toBe("done");
    expect(seen).toEqual(["step 1\n", "step 1\nstep 2\n", "step 1\nstep 2\ndone\n"]);
    expect(instantRunOne).toHaveBeenCalledTimes(3);
    // A hub that answers at once (one from before `wait`) is asked at most once a second.
    expect(sleeps.length).toBe(2);
    for (const s of sleeps) expect(s).toBeGreaterThan(900);
  });

  it("keeps asking through a hub out of reach, saying so, and stops for a run the hub no longer keeps or a closed sheet", async () => {
    sleeps.length = 0;
    const errs = [lostNetwork(), lostNetwork()];
    const instantRunOne = vi.fn(async () => {
      const e = errs.shift();
      if (e) throw e;
      return { run: run({ state: "failed", exit_code: 1 }) };
    });
    const trouble: string[] = [];
    const last = await followInstantRun({ instantRunOne } as never, "a1", "r2", { onRun: () => undefined, onTrouble: (w) => trouble.push(w), sleep });
    expect(last?.exit_code).toBe(1);
    expect(trouble).toEqual(["The hub can't be reached right now.", "The hub can't be reached right now."]);
    expect(sleeps).toEqual([2000, 4000]);

    const { HubError } = await import("./api");
    const gone = vi.fn(async () => { throw new HubError(404, "not found"); });
    expect(await followInstantRun({ instantRunOne: gone } as never, "a1", "r2", { onRun: () => undefined, sleep })).toBeNull();

    const ac = new AbortController();
    ac.abort();
    const never = vi.fn();
    expect(await followInstantRun({ instantRunOne: never } as never, "a1", "r2", { onRun: () => undefined, signal: ac.signal, sleep })).toBeNull();
    expect(never).not.toHaveBeenCalled();
  });
});
