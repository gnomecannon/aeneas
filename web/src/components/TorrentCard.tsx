import { useEffect, useRef, useState } from "react";
import { TORRENT_BUTTONS, TORRENT_TEXTS, torrentFace, torrentSizeLine, type ChatTorrent, type TorrentButton, type TorrentProposalView } from "@everythingapp/shared";
import { engine } from "../sync/engine";
import { HubError } from "../sync/api";
import { plainError } from "../lib/errors";

/** How often a card that is downloading asks the hub again, while it is on screen. */
const LOOK_MS = 5000;

/**
 * A torrent the assistant found (since 2026-12-05, CONTRACT.md Tech: torrents): its name, size, where it came from and
 * the machine it would download on, then Start and Cancel. Nothing downloads until Start is tapped; then the card
 * shows Transmission's progress, asking the hub again every few seconds while it moves and the card is on screen (each
 * look reaches the torrent server over SSH, so a card scrolled away or a hidden window does not ask). Once the hub no
 * longer keeps it (7 days), the chat's `state` says how it ended. The words are packages/shared `torrents.ts`.
 */
export function TorrentCard({ p }: { p: ChatTorrent }) {
  const [view, setView] = useState<TorrentProposalView | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [looks, setLooks] = useState(0);
  const [onScreen, setOnScreen] = useState(true);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setOnScreen(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [view === undefined]);

  useEffect(() => {
    const c = engine.client;
    if (!c) return;
    let live = true;
    void (async () => {
      try {
        const v = await c.torrentProposal(p.id);
        if (live) { setView(v); setErr(""); }
      } catch (e) {
        if (!live) return;
        if (e instanceof HubError && e.status === 404) setView(null); else setErr(plainError(e));
      }
    })();
    return () => { live = false; };
  }, [p.id, looks]);

  // Moving and seen: look again in a few seconds (and once the window shows again after it was hidden).
  const moving = !!view && torrentFace(view).moving;
  useEffect(() => {
    if (!moving || !onScreen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => { clearTimeout(timer); if (!document.hidden) timer = setTimeout(() => setLooks((n) => n + 1), LOOK_MS); };
    next();
    document.addEventListener("visibilitychange", next);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", next); };
  }, [moving, onScreen, view]);

  const tap = async (b: TorrentButton) => {
    const c = engine.client;
    if (!c) return;
    setBusy(true);
    setErr("");
    try {
      setView(await c.torrentProposalAct(p.id, b === "cancel" ? "cancel" : "start"));
    } catch (e) {
      if (e instanceof HubError && e.status === 409) setLooks((n) => n + 1);
      setErr(plainError(e));
    } finally { setBusy(false); }
  };

  if (view === undefined) return <div ref={ref} className="card col torrent-card small muted">{err || TORRENT_TEXTS.title}</div>;
  const face = torrentFace(view, p.state);
  return (
    <div ref={ref} className="card col torrent-card" role="group" aria-label={TORRENT_TEXTS.title}>
      <b>{TORRENT_TEXTS.title}</b>
      {face.showFacts && view && (
        <>
          <div className="torrent-name">{view.name}</div>
          <dl className="ia-facts small">
            <dt>{TORRENT_TEXTS.size}</dt><dd>{torrentSizeLine(view)}</dd>
            <dt>{TORRENT_TEXTS.from}</dt><dd>{view.source}</dd>
            <dt>{TORRENT_TEXTS.server}</dt><dd className="mono">{view.machine}</dd>
          </dl>
        </>
      )}
      {face.progress && <progress className="torrent-progress" max={100} value={face.progress.percent} aria-label={`${face.progress.percent}%`} />}
      <div className={face.buttons.length ? "small" : "small muted"} role="status">{face.line}</div>
      {face.error && <div className="error small">{face.error}</div>}
      {face.buttons.length > 0 && (
        <div className="row">
          {face.buttons.map((b) => <button key={b} type="button" className={b === "cancel" ? "small" : "primary small"} disabled={busy} onClick={() => void tap(b)}>{TORRENT_BUTTONS[b]}</button>)}
        </div>
      )}
      {err && <div className="error small" role="alert">{err}</div>}
    </div>
  );
}
