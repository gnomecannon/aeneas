/**
 * What the assistant's tools may call on the hub. They run in-process with the hub's own token, so this is the
 * line between "the assistant can do what the owner can" and "the assistant can do what its tools are for":
 * text from the model ends up in paths (ids, a calculator type), and a model steered by a web page or an email
 * must not reach the password vault, pairing links, setup or the owner's switches through them.
 */

/** Paths no tool reads: they hold secrets or give access (the vault's master password and file, a pairing link). */
const NO_READ = [
  "/connections/password-manager/keepass",
  "/setup/pair",
  "/setup/backup/reveal",
  "/vault/export",
  "/feeds",
  // Another person's hub: its pairing codes and who is on this machine.
  "/hubs",
  // The Mail screen's mail (since 2026-11-17): a mail could otherwise steer the model into reading other mail.
  "/mail",
  // Sending (since 2026-11-24): only the owner, pressing Send on the Mail screen, ever sends. Named on their own as
  // well, so they stay closed whatever becomes of the line above: a mail must never steer the model into sending one.
  "/mail/send",
  "/mail/outbox",
  // A mail the assistant wrote waits for the owner's tap on its card: the assistant can never send it itself.
  "/mail/proposals",
  // Torrents (since 2026-12-05): the torrent server's settings and Start on a card are the owner's alone; the
  // assistant's torrent tools reach Transmission only through the hub (torrents.ts), never through these routes.
  "/torrents",
];

/** Paths a tool may change: syncing a linked account now. Every other write under these prefixes is the owner's. */
/** `/invitations` (since 2026-11-25): an answer tells the organizer, so only the owner's press or answer_invitation after their yes answers one. */
/**
 * `/instant-actions` (since 2026-12-05): approving, taking back and running a saved command on a machine are the
 * owner's slide alone; the routes also refuse any call the hub marks as the assistant's (x-ea-origin).
 */
/** `/tech` (since 2026-12-21): removing a machine from Tech, with its checks and readings, is the owner's press alone. */
const OWNER_WRITES = ["/connections", "/space", "/modules", "/setup", "/profile", "/imports", "/devices", "/prefs/feel", "/prefs/sources", "/sync", "/hubs", "/invitations", "/instant-actions", "/tech"];
const TOOL_WRITES = /^\/connections\/(steam|letterboxd|atlassian|google|icloud)\/sync$/;

/**
 * Why a tool call is refused, or null when it may go ahead. The path must be a plain hub path: no `.` or `..`
 * segment (the router would resolve `/calc/../connections/...`), encoded or not, no backslash, no other host.
 */
export function refuseToolCall(method: string, rawPath: string): string | null {
  if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("\\")) return "not a hub path";
  const [pathPart] = rawPath.split(/[?#]/, 1);
  const parts: string[] = [];
  for (const seg of pathPart.split("/").slice(1)) {
    let d: string;
    try { d = decodeURIComponent(seg); } catch { return "a path part is not valid"; }
    if (d === "." || d === ".." || d.includes("/") || d.includes("\\") || /[\u0000-\u001f]/.test(d)) return "a path part is not allowed";
    parts.push(d);
  }
  // Compared decoded, as the router matches it (/setup/pai%72 is /setup/pair there).
  const p = `/${parts.join("/")}`.replace(/\/+$/, "") || "/";
  const under = (pre: string) => p === pre || p.startsWith(pre + "/");
  if (NO_READ.some(under)) return "that part of the hub is only for the owner";
  if (method.toUpperCase() !== "GET" && OWNER_WRITES.some(under) && !TOOL_WRITES.test(p)) return "only the owner changes that, in Settings";
  return null;
}
