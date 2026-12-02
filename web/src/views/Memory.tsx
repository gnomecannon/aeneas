import { plainError } from "../lib/errors";
import { useEffect, useMemo, useState } from "react";
import { categoryLabel, factTitle, type Entity } from "@everythingapp/shared";
import { useEntities } from "../sync/hooks";
import { createEntity, updateEntity, softDelete } from "../sync/edits";
import { engine } from "../sync/engine";
import type { LedgerF } from "../lib/memory";
import { fmtDateTime } from "../lib/time";
import { DraftInput } from "../components/DraftField";
import { EmptyState } from "../components/EmptyState";

type FactF = { category: string; key: string; value: string; source?: string; confidence?: number; private?: boolean };
type RuleF = { text: string; enforce: string; pattern?: string; active: boolean };
// like, dislike and gift_idea (since 2026-11-25) are about other people; a person's page shows them by section.
const CATS = ["identity", "constraint", "preference", "health", "relationship", "host", "project", "gear", "history", "like", "dislike", "gift_idea"];
/** Folded fact categories, kept on this device. */
const FOLDED_KEY = "memory.folded";

function readFolded(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}

/** Whether `words` all appear in any of `fields` (case blind): "dog name" finds dog:name Pepper. */
export function memoryMatch(words: string, ...fields: unknown[]): boolean {
  const hay = fields.map((f) => String(f ?? "")).join(" ").toLowerCase();
  return words.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** Open ledgers from the hub, else the local copy. */
function Ledgers({ query }: { query: string }) {
  const local = useEntities("ledger", (e) => e.fields.open !== false);
  const [hub, setHub] = useState<Entity[] | null>(null);
  useEffect(() => {
    let alive = true;
    engine.client
      ?.ledgers(true)
      .then((l) => alive && setHub(l))
      .catch(() => alive && setHub(null));
    return () => {
      alive = false;
    };
  }, [local.length]);
  const ledgers = (hub ?? local)
    .filter((l) => memoryMatch(query, (l.fields as LedgerF).topic))
    .slice()
    .sort((a, b) => (a.updated_at > b.updated_at ? -1 : 1));
  if (query.trim() && !ledgers.length) return null;
  return (
    <section style={{ marginTop: 20 }}>
      <h2>Open ledgers</h2>
      {!ledgers.length && <div className="empty">No open troubleshooting sessions.</div>}
      <div className="list">
        {ledgers.map((l) => {
          const f = l.fields as LedgerF;
          return (
            <div key={l.id} className="item">
              <div className="body">
                <div className="t">{f.topic}</div>
                <div className="meta">
                  <span>{(f.tried ?? []).length} tried</span>
                  <span>{(f.ruled_out ?? []).length} ruled out</span>
                  <span>{(f.confirmed ?? []).length} confirmed</span>
                  <span>{fmtDateTime(l.updated_at)}</span>
                  <a href={`#/assistant/${encodeURIComponent(f.session_id)}`}>open in Assistant</a>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Memory() {
  const facts = useEntities("fact");
  const rules = useEntities("rule");
  const people = useEntities("person");
  // Who a like, dislike or gift idea is about, for its title: the person it is linked to by their first name, else
  // the name it was kept with.
  const firstNames = useMemo(() => new Map(people.map((p) => [p.id, String(p.fields.given_name || p.fields.name || "")])), [people]);
  const titleOf = (f: Entity) => factTitle(String(f.fields.key ?? ""), firstNames.get(String(f.fields.person_id ?? "")) || String(f.fields.person ?? "") || undefined);
  const [seen, setSeen] = useState<{ facts: Entity[]; rules: Entity[] } | null>(null);
  const [seenErr, setSeenErr] = useState("");
  const [nf, setNf] = useState({ category: "preference", key: "", value: "" });
  const [nr, setNr] = useState("");
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<Set<string>>(readFolded);
  const searching = !!query.trim();
  const toggle = (cat: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
      } catch {
        /* private window: folding still works until the page reloads */
      }
      return next;
    });

  useEffect(() => {
    let alive = true;
    engine.client
      ?.aiMemory()
      .then((m) => alive && setSeen(m))
      .catch((e) => alive && setSeenErr(plainError(e)));
    return () => {
      alive = false;
    };
  }, [facts.length, rules.length]);

  const grouped = useMemo(() => {
    const m = new Map<string, { f: Entity; title: string }[]>();
    for (const f of facts) {
      const x = f.fields as FactF;
      // The title shown is searched too: "current weight" finds weight:current.
      const title = titleOf(f);
      if (!memoryMatch(query, x.category, x.key, title, x.value)) continue;
      m.set(x.category, [...(m.get(x.category) ?? []), { f, title }]);
    }
    // By the title shown, which is what a row reads.
    return CATS.filter((c) => m.has(c)).map((c) => [c, m.get(c)!.sort((a, b) => a.title.localeCompare(b.title)).map((r) => r.f)] as const);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, query, firstNames]);
  const shownRules = useMemo(() => rules.filter((r) => memoryMatch(query, (r.fields as RuleF).text, (r.fields as RuleF).pattern)), [rules, query]);
  const factCount = grouped.reduce((n, [, items]) => n + items.length, 0);

  return (
    <div>
      <h1>Memory</h1>
      <input type="search" placeholder="Search facts, rules and ledgers" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search memory" style={{ marginBottom: 6 }} />
      {searching && (
        <div className="muted small" role="status" style={{ marginBottom: 8 }}>
          {factCount} fact{factCount === 1 ? "" : "s"} and {shownRules.length} rule{shownRules.length === 1 ? "" : "s"} match
        </div>
      )}
      <section>
        <div className="row between">
          <h2>Facts</h2>
          {!searching && grouped.length > 1 && (
            <button
              className="small ghost"
              onClick={() => {
                const all = folded.size >= grouped.length ? new Set<string>() : new Set(grouped.map(([c]) => c));
                setFolded(all);
                try {
                  localStorage.setItem(FOLDED_KEY, JSON.stringify([...all]));
                } catch {
                  /* kept until the page reloads */
                }
              }}
            >
              {folded.size >= grouped.length ? "Open all" : "Fold all"}
            </button>
          )}
        </div>
        <form
          className="row"
          style={{ marginBottom: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!nf.key.trim() || !nf.value.trim()) return;
            void createEntity("fact", { ...nf, key: nf.key.trim(), value: nf.value.trim(), source: "user", confidence: 1 }).then(() => setNf({ ...nf, key: "", value: "" }));
          }}
        >
          <select value={nf.category} onChange={(e) => setNf({ ...nf, category: e.target.value })} style={{ width: "auto" }} aria-label="Category">
            {CATS.map((c) => (
              <option key={c} value={c}>{categoryLabel(c)}</option>
            ))}
          </select>
          <input placeholder="key" value={nf.key} onChange={(e) => setNf({ ...nf, key: e.target.value })} style={{ width: 160 }} aria-label="Key" />
          <input placeholder="value" className="grow" value={nf.value} onChange={(e) => setNf({ ...nf, value: e.target.value })} aria-label="Value" />
          <button type="submit" disabled={!nf.key.trim() || !nf.value.trim()}>
            Add
          </button>
        </form>
        {!facts.length && <EmptyState icon="memory" title="No facts yet" help="Tell the assistant about yourself and what it learns shows here." />}
        {facts.length > 0 && searching && !grouped.length && <div className="muted small">No facts match.</div>}
        {grouped.map(([cat, items]) => {
          // A search shows every category it finds something in, folded or not.
          const open = searching || !folded.has(cat);
          return (
          <div key={cat} className="card">
            <h3 style={{ margin: 0 }}>
              <button className="fold-head" onClick={() => toggle(cat)} aria-expanded={open} disabled={searching}>
                <span aria-hidden="true">{open ? "▾" : "▸"}</span> {categoryLabel(cat)} <span className="muted small">{items.length}</span>
              </button>
            </h3>
            {open && (
            <div className="fact-rows" style={{ marginTop: 8 }}>
              {items.map((f) => {
                const x = f.fields as FactF;
                return (
                  <div key={f.id} className="kv">
                    {/* A title in words ("Current weight"); the key it is kept under stays below it, small, to edit. */}
                    <div className="fact-name">
                      <div className="fact-title">{titleOf(f)}</div>
                      <DraftInput item={f} field="key" className="inline-edit mono fact-key" aria-label="Key" title="The key the assistant keeps it under" />
                    </div>
                    <DraftInput item={f} field="value" className="inline-edit" aria-label="Value" />
                    <div className="row" style={{ flexWrap: "nowrap" }}>
                      <label className="small" style={{ margin: 0, whiteSpace: "nowrap" }}>
                        <input type="checkbox" checked={!!x.private} onChange={(e) => updateEntity(f, { private: e.target.checked })} /> private
                      </label>
                      <button className="small ghost danger" onClick={() => confirm("Delete this fact") && softDelete(f)}>
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </div>
          );
        })}
      </section>
      <section style={{ marginTop: 20 }}>
        <h2>Rules</h2>
        <form
          className="row"
          style={{ marginBottom: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!nr.trim()) return;
            void createEntity("rule", { text: nr.trim(), enforce: "prompt", active: true }).then(() => setNr(""));
          }}
        >
          <input placeholder="New rule" className="grow" value={nr} onChange={(e) => setNr(e.target.value)} aria-label="New rule" />
          <button type="submit" disabled={!nr.trim()}>
            Add
          </button>
        </form>
        {!rules.length && <EmptyState icon="procedures" title="No rules" help="A rule is something the assistant always follows. Type one above." />}
        {rules.length > 0 && searching && !shownRules.length && <div className="muted small">No rules match.</div>}
        <div className="list">
          {shownRules.map((r) => {
            const x = r.fields as RuleF;
            return (
              <div key={r.id} className="item">
                <input type="checkbox" checked={x.active !== false} onChange={(e) => updateEntity(r, { active: e.target.checked })} title="active" aria-label="Active" style={{ marginTop: 8 }} />
                <div className="body">
                  <DraftInput item={r} field="text" className="inline-edit" aria-label="Rule text" />
                  <div className="meta">
                    <select value={x.enforce} onChange={(e) => updateEntity(r, { enforce: e.target.value })} className="inline-edit" style={{ width: "auto" }} aria-label="Enforce">
                      <option value="prompt">prompt</option>
                      <option value="filter">filter</option>
                      <option value="both">both</option>
                    </select>
                    {x.pattern && <span className="mono">/{x.pattern}/</span>}
                    <button className="small ghost danger" onClick={() => confirm("Delete this rule") && softDelete(r)}>
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      <Ledgers query={query} />
      <section style={{ marginTop: 20 }}>
        <h2>What the assistant sees</h2>
        {seenErr && <div className="error">{seenErr}</div>}
        {!seen && !seenErr && <div className="muted small">Needs the hub.</div>}
        {seen && (
          <div className="card">
            <div className="small muted">
              {seen.facts.length} facts, {seen.rules.length} rules injected{searching ? "; those matching the search:" : ""}
            </div>
            <ul className="small" style={{ paddingLeft: 18, margin: "6px 0" }}>
              {seen.facts.filter((f) => memoryMatch(query, f.fields.category, f.fields.key, f.fields.value)).map((f) => (
                <li key={f.id}>
                  <span className="mono">
                    {String(f.fields.category)}:{String(f.fields.key)}
                  </span>{" "}
                  {String(f.fields.value)}
                </li>
              ))}
            </ul>
            <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
              {seen.rules.filter((r) => memoryMatch(query, r.fields.text)).map((r) => (
                <li key={r.id}>{String(r.fields.text)}</li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
