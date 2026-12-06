import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

/**
 * Search index. Plain words, so a typed prefix finds the word ("universit" finds University); plurals and tenses are
 * matched by the query (toFtsQuery). Porter stemming broke prefixes and was taken out. Changing the tokenizer needs a
 * new Store.FTS_VERSION, which recreates the table on the next start.
 */
export const FTS_TABLE = `CREATE VIRTUAL TABLE IF NOT EXISTS entities_fts USING fts5(
  id UNINDEXED,
  kind UNINDEXED,
  title,
  text,
  tokenize = 'unicode61 remove_diacritics 2'
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  space TEXT NOT NULL DEFAULT 'personal',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  fields TEXT NOT NULL,
  field_ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS entities_kind ON entities(kind, space);
CREATE INDEX IF NOT EXISTS entities_updated ON entities(updated_at);

CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_entity ON changes(entity_id);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  push_token TEXT,
  registered_at TEXT NOT NULL,
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS vault_files (
  path TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  mtime TEXT NOT NULL,
  size INTEGER NOT NULL,
  entity_id TEXT
);

CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id TEXT NOT NULL,
  at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS checks_monitor_at ON checks(monitor_id, at);
CREATE INDEX IF NOT EXISTS checks_at ON checks(at);

-- Mail a linked mailbox listed for the filer (any mail source): the message id, when it arrived and what was filed. Never the mail itself.
CREATE TABLE IF NOT EXISTS mail (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL,
  id TEXT NOT NULL,
  at TEXT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  UNIQUE (account, id)
);
CREATE INDEX IF NOT EXISTS mail_state ON mail(state, n);
-- What a mail is about (a subscription, a pet's due vaccine) and the newest mail applied to it, so older mail never wins.
CREATE TABLE IF NOT EXISTS mail_keys (
  key TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  entity_id TEXT
);
-- Calendar sync (calendar-sync.ts): each event the hub keeps in step with a calendar server, with the server's copy as
-- last read (its address, etag and text) and the fields both sides agreed on then. recurring = 1 for an occurrence of
-- a repeating event, which is only read.
CREATE TABLE IF NOT EXISTS caldav_events (
  entity_id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  calendar TEXT NOT NULL,
  url TEXT NOT NULL,
  uid TEXT NOT NULL,
  etag TEXT,
  data TEXT,
  snap TEXT NOT NULL,
  recurring INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS caldav_events_account ON caldav_events(account, uid);
-- The note linker: the text it last read for each note (a hash of title, folder and text), so a note is read again
-- only when it changes, and the tries on a version it could not read.
CREATE TABLE IF NOT EXISTS note_analysis (
  id TEXT PRIMARY KEY,
  hash TEXT,
  at TEXT,
  tried_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
-- Captures waiting to be sorted or filed, and the unsorted count, found without reading every capture's JSON (photos
-- included): partial indexes on the fields the filing job and Today ask about (Store.listWhere writes the same
-- expressions).
CREATE INDEX IF NOT EXISTS capture_filing ON entities(json_extract(fields, '$.filing')) WHERE kind = 'capture' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS capture_sort ON entities(json_type(fields, '$.sort')) WHERE kind = 'capture' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS capture_processed ON entities(json_type(fields, '$.processed')) WHERE kind = 'capture' AND deleted_at IS NULL;
-- A sensor's readings by time (sensors.ts readingsSince): the Sensors screen read every reading once per sensor, 0.35 s
-- for 64 sensors and 22,000 readings; 2 ms with this.
CREATE INDEX IF NOT EXISTS reading_sensor_at ON entities(json_extract(fields, '$.sensor'), json_extract(fields, '$.at')) WHERE kind = 'reading' AND deleted_at IS NULL;
-- When each nightly job last ran (schedule.ts), so a run missed while the hub was off or asleep is made up.
CREATE TABLE IF NOT EXISTS jobs (
  label TEXT PRIMARY KEY,
  last_run TEXT NOT NULL
);
-- Instant actions (instant-actions.ts, since 2026-12-05): the owner's approval of each one's exact command, machine,
-- shell and time limit, as a digest. Kept only here: an action's synced fields can be written by any device or the
-- assistant, so they never decide whether it runs.
CREATE TABLE IF NOT EXISTS instant_approvals (
  action_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  device_id TEXT
);
-- Why the hub took an approval away, once its row above is gone: changed (its command, machine name, shell or time
-- limit was written anew) or machine_changed (its machine changed in Machines), so a run refused for it can say which.
-- No row here and none above: never approved, or the owner took it back.
CREATE TABLE IF NOT EXISTS instant_lapsed (
  action_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);

${FTS_TABLE}
`;

/** Open (and create) the hub database with WAL and the full schema. */
export function openDb(dbPath: string): DB {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 15000");
  // Deleted rows are overwritten with zeros, so a wiped chat or entity cannot be recovered from free pages.
  db.pragma("secure_delete = ON");
  db.exec(SCHEMA);
  return db;
}

/**
 * Chats, the AI call log and host command output live in their own file (chats.sqlite), never in the nightly
 * backups, so wiping them is complete: no copy survives on the hub machine or in its backups.
 */
const CHAT_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  messages TEXT NOT NULL,
  title TEXT,
  summary TEXT,
  summary_upto INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  think INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_last_at ON sessions(last_at);
CREATE TABLE IF NOT EXISTS ai_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  session_id TEXT,
  task_type TEXT,
  backend TEXT NOT NULL,
  model TEXT NOT NULL,
  redactions INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  ms INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT
);
CREATE TABLE IF NOT EXISTS ai_actions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  host TEXT NOT NULL,
  command TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  rollback TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ran_at TEXT,
  exit_code INTEGER,
  output TEXT,
  journal_id TEXT,
  lookup INTEGER NOT NULL DEFAULT 0,
  payload TEXT,
  ms INTEGER,
  timed_out INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ai_actions_session ON ai_actions(session_id, created_at);
-- Torrents the assistant showed as a card for the owner's Start (torrents.ts, since 2026-12-05), kept 7 days with the
-- chat they belong to. metainfo: the .torrent file the hub fetched and the card showed (base64), so Start adds exactly it.
CREATE TABLE IF NOT EXISTS torrent_proposals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  state TEXT NOT NULL,
  made_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  link TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER,
  files INTEGER,
  info_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  machine TEXT NOT NULL,
  metainfo TEXT,
  error TEXT,
  started_at TEXT
);
CREATE INDEX IF NOT EXISTS torrent_proposals_session ON torrent_proposals(session_id);
`;

export function openChatDb(dbPath: string): DB {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 15000");
  db.pragma("secure_delete = ON");
  db.exec(CHAT_SCHEMA);
  // Since 2026-11-19: an approved command the model said only looks (its journal entry stays out of History).
  const cols = new Set((db.prepare("PRAGMA table_info(ai_actions)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("lookup")) db.exec("ALTER TABLE ai_actions ADD COLUMN lookup INTEGER NOT NULL DEFAULT 0");
  // Since 2026-11-20: a machine setup the assistant proposed (kind setup): its address, user and password item.
  if (!cols.has("payload")) db.exec("ALTER TABLE ai_actions ADD COLUMN payload TEXT");
  // Since 2026-12-05: how long a command ran and whether its time limit stopped it (an instant action's result line).
  if (!cols.has("ms")) db.exec("ALTER TABLE ai_actions ADD COLUMN ms INTEGER");
  if (!cols.has("timed_out")) db.exec("ALTER TABLE ai_actions ADD COLUMN timed_out INTEGER NOT NULL DEFAULT 0");
  // Since 2026-12-05: the chat's Think harder switch, kept with the chat so every device shows it.
  const sessionCols = new Set((db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map((c) => c.name));
  if (!sessionCols.has("think")) db.exec("ALTER TABLE sessions ADD COLUMN think INTEGER NOT NULL DEFAULT 0");
  return db;
}

const CHAT_TABLES = ["sessions", "ai_calls", "ai_actions"] as const;

/**
 * Move chat tables an older hub kept in the main database into the chat database, then drop them from the main
 * one and VACUUM it so their pages are gone. Runs once; later starts find nothing to move.
 */
export function moveChatTables(main: DB, chats: DB): { moved: Record<string, number> } {
  const moved: Record<string, number> = {};
  const has = (t: string) => !!main.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!CHAT_TABLES.some(has)) return { moved };
  for (const t of CHAT_TABLES) {
    if (!has(t)) continue;
    const rows = main.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
    const target = new Set((chats.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name));
    chats.transaction(() => {
      for (const r of rows) {
        const cols = Object.keys(r).filter((c) => target.has(c) && !(t === "ai_calls" && c === "id"));
        chats.prepare(`INSERT OR REPLACE INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => r[c] as never));
      }
    })();
    moved[t] = rows.length;
    main.exec(`DROP TABLE ${t}`);
  }
  main.pragma("wal_checkpoint(TRUNCATE)");
  main.exec("VACUUM");
  return { moved };
}
