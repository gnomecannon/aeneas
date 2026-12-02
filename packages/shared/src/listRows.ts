/**
 * Words for rows of a list, shared so every device draws the same row: a remembered fact's title made from its key
 * ("weight:current" reads "Current weight"), and a person's circle (initials on a color picked from their name) and the
 * line under their name. EACore `ListRows` is the same rules; both read the cases in test/list-rows-cases.json.
 */

/** Key segments that say which one of a thing ("current", "latest"): they read first, "Current weight". */
const WHICH = new Set(["current", "latest", "last", "first", "main", "primary", "preferred", "default", "usual", "favorite", "favourite", "previous", "next", "old", "new"]);

/** Short forms a key uses that read better spelled out, or in capitals. Only whole lower case words. */
const SPELLED: Record<string, string> = { bp: "blood pressure", dob: "date of birth", tz: "time zone", ip: "IP", os: "OS", vpn: "VPN", url: "URL", ssh: "SSH", id: "ID" };

/** The first segment of a like, dislike or gift idea's key (personFactKey): the rest is the value's own words, which
 * the row shows anyway. */
const ABOUT_PERSON: Record<string, string> = { like: "likes", dislike: "dislikes", gift: "gift idea" };

/** A capture kept as a fact gets a key from its first words (classifyCapture), "remember_that_my_dog_is_pepper". */
const CAPTURE_LEAD = /^(?:fact|remember that|remember)\s+(?=\S)/i;

/** One key segment as words: `_`, `-`, `.`, `/` and runs of spaces are one space; "favoriteColor" is "favorite color". */
function segmentWords(seg: string): string {
  let out = "";
  const chars = [...seg];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "_" || c === "-" || c === "." || c === "/" || /\s/.test(c)) { out += " "; continue; }
    const prev = chars[i - 1] ?? "", next = chars[i + 1] ?? "";
    const lower = (s: string) => s !== "" && s !== s.toUpperCase() && s === s.toLowerCase();
    const upper = (s: string) => s !== "" && s !== s.toLowerCase() && s === s.toUpperCase();
    if (upper(c) && lower(prev) && lower(next)) { out += " " + c.toLowerCase(); continue; }
    out += c;
  }
  return out.split(" ").filter(Boolean).map((w) => SPELLED[w] ?? w).join(" ");
}

/**
 * A fact's title from its key, for a row: segments split at `:` read as words joined by ", " ("jamie:likes" reads
 * "Jamie, likes"); a last segment saying which one moves to the front ("weight:current" reads "Current weight"); a
 * like, dislike or gift idea reads "Likes" (with `person`, "Jamie, likes"), since its key only repeats the value. The
 * first letter is a capital; the rest keep the key's own case. An empty key reads "Untitled".
 */
/**
 * A fact category in words, as EACore's `FactCategory.label` says it: "gift_idea" is "Gift idea". The web's Memory
 * headings showed the raw word ("GIFT_IDEA").
 */
export function categoryLabel(category: string): string {
  const words = String(category ?? "").replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function factTitle(key: string, person?: string): string {
  const parts = String(key ?? "").split(":").map(segmentWords).filter(Boolean);
  if (!parts.length) return "Untitled";
  const who = String(person ?? "").trim();
  const about = parts.length >= 2 ? ABOUT_PERSON[parts[0].toLowerCase()] : undefined;
  let words: string;
  if (about) words = who ? `${who}, ${about}` : about;
  else if (parts.length >= 2 && WHICH.has(parts[parts.length - 1].toLowerCase())) words = `${parts[parts.length - 1]} ${parts.slice(0, -1).join(", ")}`;
  else if (parts.length === 1) words = parts[0].replace(CAPTURE_LEAD, "");
  else words = parts.join(", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The circles' fills: white initials read on each at 4.5:1 or more, and each stands out from a light or a dark page. */
export const AVATAR_COLORS = ["#2b67c4", "#0f7c86", "#2f7d3a", "#836410", "#a6551a", "#c03a3a", "#a83e8e", "#7a50cc"];

/** The letters in a person's circle, as Contacts draws them: the first letters of the first and last words of their
 * name ("Jamie Hill" gives JH), one letter for a one-word name, "?" for none. */
export function personInitials(name: string): string {
  const firsts = String(name ?? "").trim().split(/\s+/).map((w) => [...w].find((c) => /[\p{L}\p{N}]/u.test(c))).filter((c): c is string => !!c);
  if (!firsts.length) return "?";
  return (firsts.length >= 2 ? firsts[0] + firsts[firsts.length - 1] : firsts[0]).toUpperCase();
}

/** Which of AVATAR_COLORS is a person's: from their name (FNV-1a over its UTF-16 units, lower case, trimmed), so the
 * same name has the same color on every device and after every sync. */
export function avatarColorIndex(name: string, count = AVATAR_COLORS.length): number {
  let h = 0x811c9dc5;
  const s = String(name ?? "").trim().toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % count;
}

type PersonLike = { deleted_at?: string | null; fields: Record<string, unknown> };

/** Days until `date` (YYYY-MM-DD or --MM-DD) comes round again from `today`, Feb 29 on Feb 28 in other years. */
function daysUntil(raw: unknown, today: Date): number | undefined {
  const m = /^(\d{4}|-)-?(\d{2})-(\d{2})$/.exec(String(raw ?? "").trim());
  if (!m) return undefined;
  const month = Number(m[2]) - 1, day = Number(m[3]);
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined;
  const on = (y: number) => new Date(y, month, month === 1 && day === 29 && new Date(y, 1, 29).getMonth() !== 1 ? 28 : day);
  let next = on(today.getFullYear());
  if (next < today) next = on(today.getFullYear() + 1);
  return Math.round((next.getTime() - today.getTime()) / 86400000);
}

/**
 * The line under a person's name in People: how you know them (their relationship) when that is known, else their
 * birthday or anniversary when it is 30 days away or less ("Birthday in 5 days", "Anniversary tomorrow"), else
 * nothing.
 */
export function personSubtitle(p: PersonLike, now: Date): string | undefined {
  const rel = String(p.fields.relationship ?? "").trim();
  if (rel) return rel.charAt(0).toUpperCase() + rel.slice(1);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dates = [{ label: "birthday", date: p.fields.birthday }, ...(Array.isArray(p.fields.dates) ? (p.fields.dates as { label?: unknown; date?: unknown }[]) : [])];
  let best: { what: string; days: number } | undefined;
  for (const d of dates) {
    const what = String(d?.label ?? "").trim().toLowerCase();
    if (what !== "birthday" && what !== "anniversary") continue;
    const days = daysUntil(d?.date, today);
    if (days === undefined || days > 30) continue;
    if (!best || days < best.days) best = { what, days };
  }
  if (!best) return undefined;
  const when = best.days === 0 ? "today" : best.days === 1 ? "tomorrow" : `in ${best.days} days`;
  return `${best.what === "birthday" ? "Birthday" : "Anniversary"} ${when}`;
}
