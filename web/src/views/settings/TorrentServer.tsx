import { useEffect, useState } from "react";
import { engine } from "../../sync/engine";
import type { TorrentServer } from "../../sync/api";
import { useHubReady } from "../../sync/hooks";
import { errorText } from "./common";

type PasswordWay = "file" | "item" | "none";

/**
 * The torrent server (since 2026-12-05, CONTRACT.md Tech: torrents): the Transmission the assistant's torrent cards
 * start on. A machine from Machines (Linux or Mac, or the hub's own), the address Transmission answers on there, its
 * user name and where its password is. Check asks Transmission for its version, so a wrong password or a server that
 * is gone shows here rather than on a card.
 */
export function TorrentServerSettings() {
  const ready = useHubReady();
  const [loaded, setLoaded] = useState<{ server: TorrentServer | null; machines: string[]; default_address: string } | null>(null);
  const [machine, setMachine] = useState("");
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("");
  const [way, setWay] = useState<PasswordWay>("none");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const show = (r: { server: TorrentServer | null; machines: string[]; default_address: string }) => {
    setLoaded(r);
    const s = r.server;
    setMachine(s?.machine ?? "");
    setAddress(s?.address && s.address !== r.default_address ? s.address : "");
    setUser(s?.user ?? "");
    setWay(s?.password_file ? "file" : s?.password_item ? "item" : "none");
    setSecret(s?.password_file ?? s?.password_item ?? "");
  };
  useEffect(() => {
    engine.client?.torrentServer().then(show, (e) => setErr(errorText(e)));
  }, [ready]);

  const act = async (f: () => Promise<string>) => {
    setBusy(true);
    setErr("");
    setNote("");
    try { setNote(await f()); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const save = () => act(async () => {
    const c = engine.client!;
    await c.setTorrentServer({ machine, address: address.trim(), user: user.trim(), ...(way === "file" ? { password_file: secret.trim() } : way === "item" ? { password_item: secret.trim() } : {}) });
    show(await c.torrentServer());
    return "Saved.";
  });
  const check = () => act(async () => `Transmission ${(await engine.client!.checkTorrentServer()).version} answers.`);
  const remove = () => act(async () => {
    const c = engine.client!;
    await c.removeTorrentServer();
    show(await c.torrentServer());
    return "Removed. The assistant no longer offers torrents.";
  });

  if (!loaded) return err ? <div className="error">{err}</div> : null;
  const saved = !!loaded.server;
  const canSave = !!machine && (way === "none" || !!secret.trim()) && !busy;
  return (
    <div className="col">
      <div className="muted small">The assistant can show you a torrent to download here. Nothing starts until you tap Start on its card.</div>
      <div className="torrent-form">
        <label htmlFor="torrent-machine">Machine</label>
        <select id="torrent-machine" value={machine} onChange={(e) => setMachine(e.target.value)}>
          <option value="">Choose a machine</option>
          {[...new Set([...loaded.machines, ...(loaded.server ? [loaded.server.machine] : [])])].map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <label htmlFor="torrent-address">Address</label>
        <div className="col">
          <input id="torrent-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={loaded.default_address} autoCapitalize="off" spellCheck={false} aria-describedby="torrent-address-hint" />
          <span id="torrent-address-hint" className="muted small">Where Transmission answers on that machine: its RPC address, or a socket path starting with /.</span>
        </div>
        <label htmlFor="torrent-user">User name</label>
        <input id="torrent-user" value={user} onChange={(e) => setUser(e.target.value)} autoCapitalize="off" spellCheck={false} />
        <label htmlFor="torrent-password">Password</label>
        <select id="torrent-password" value={way} onChange={(e) => { setWay(e.target.value as PasswordWay); setSecret(""); }}>
          <option value="file">A file on that machine</option>
          <option value="item">A password manager item</option>
          <option value="none">None</option>
        </select>
        {way !== "none" && (
          <>
            <label htmlFor="torrent-secret">{way === "file" ? "Password file" : "Item"}</label>
            <input
              id="torrent-secret"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={way === "file" ? "~/.config/transmission/password" : "Item name"}
              autoCapitalize="off"
              spellCheck={false}
            />
          </>
        )}
      </div>
      <div className="row">
        <button type="button" className="primary small" disabled={!canSave} onClick={() => void save()}>Save</button>
        {saved && <button type="button" className="small" disabled={busy} onClick={() => void check()}>Check</button>}
        {saved && <button type="button" className="small ghost" disabled={busy} onClick={() => void remove()}>Remove</button>}
      </div>
      {note && <div className="small" role="status">{note}</div>}
      {err && <div className="error small" role="alert">{err}</div>}
    </div>
  );
}
