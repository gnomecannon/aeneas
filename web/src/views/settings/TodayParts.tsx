import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import {
  NO_LIST, TODAY_CARDS, TODAY_PARTS, TODAY_TOP, defaultToday, isDefaultToday, listChosen, todayCardOrder, todayTodoLists,
  todayTodoWork, todayWithOrder, todayWithShown, todayWithTodoLists, todayWithTodoWork, workSetUp, type TodayCard, type TodayPart, type TodaySetting, type TodoScope,
} from "@everythingapp/shared";
import { updateFeel, useFeel } from "../../feel/store";
import { useSourceLists, type KeptList } from "../../lib/sources";
import { LIST_CHOOSER_TEXT, ListBoxes } from "../../components/ListChooser";
import { SubPage } from "./common";
import { useEntities } from "../../sync/hooks";
import { useWorkOn } from "../../lib/workSpace";
import { useModules } from "../../lib/modules";

/**
 * What Theme, Today says, and Today's own lines about it: the same words as the Apple apps' (EACore `TodayText`;
 * web/src/lib/todayParts.test.ts keeps the two the same).
 */
export const TODAY_TEXT = {
  intro: "Choose which parts Today shows and in what order. Every device follows.",
  top: "At the top",
  topNote: "This line stays at the top of Today. It can only be shown or hidden.",
  cards: "Cards",
  drag: "Drag a card by its handle to move it.",
  wide: "On a wide window the cards fill the columns in this order. Tech sits at the top of the card after it.",
  moveUp: "Move up",
  moveDown: "Move down",
  reset: "Reset",
  resetAsk: "Put Today back to every part shown, in the usual order?",
  edit: "Edit Today",
  none: "No cards are shown.",
  usual: "Usual order",
  yours: "Your order",
  allShown: "all shown",
  todoLists: "Lists in To do",
  todoListsNote: "Choose which Reminders lists fill the To do card. Every device follows.",
  allLists: "All lists",
  chosenLists: "Only these lists",
  noneChosen: "No lists are chosen for To do.",
  todoShow: "Show",
  all: "All",
  personal: "Personal",
  todoWork: "Work tasks on Today",
  todoWorkNote: "Shows All, Personal and Work above To do. Off keeps To do to personal tasks.",
  ...LIST_CHOOSER_TEXT,
} as const;

/** The To do card's buttons, by the choice each makes. */
export const TODO_SCOPE_TEXT: Record<TodoScope, string> = { all: TODAY_TEXT.all, personal: TODAY_TEXT.personal, work: TODAY_TEXT.work };

/** Each part's name and the line under it saying what it holds; the same words as EACore `TodayText.parts`. */
export const TODAY_PART_TEXT: Record<TodayPart, { name: string; holds: string }> = {
  now: { name: "Now and free time", holds: "The task you started, else what is on now or next, and your free time." },
  tech: { name: "Tech", holds: "One line with the light for your machines, checks and readings. It shows only while something is watched." },
  needs: { name: "Needs you", holds: "Reminders that have come due, renewals, follow-ups, medicine not logged, and captures that could not be filed." },
  schedule: { name: "Schedule", holds: "Today's plans in time order, free time to schedule, and the people in them." },
  todo: { name: "To do", holds: "The task you are doing or the next one, then your other open tasks." },
  sofar: { name: "Today so far", holds: "Today's numbers, the diary's lines, finished tasks and logs." },
  coming: { name: "Coming up", holds: "Tomorrow's plans, and birthdays and other dates in the next two weeks." },
  word: { name: "Word of the day", holds: "A new word each day, with its meaning, from the kinds of words you chose." },
};

/** Whether the editor lists a part: Word of the day only while module `words` is on. */
export function todayListed(part: TodayPart, words: boolean): boolean {
  return part !== "word" || words;
}

/**
 * The whole order of the cards from the order of those listed: a card not listed (Word of the day while its module is
 * off) keeps its place, right after the card it followed, so moving the others never moves it.
 */
export function withUnlisted(all: readonly TodayCard[], listed: readonly TodayCard[]): TodayCard[] {
  const out = [...listed];
  all.forEach((c, i) => {
    if (out.includes(c)) return;
    const before = i === 0 ? -1 : out.indexOf(all[i - 1]);
    out.splice(before + 1, 0, c);
  });
  return out;
}

/**
 * The line under Today in Theme: "Usual order, all shown", "Your order, 2 hidden". Word of the day counts only while
 * its module is on, as the editor lists it.
 */
export function todaySummary(s: TodaySetting, words = true): string {
  const hidden = TODAY_PARTS.filter((p) => todayListed(p, words) && s.hidden.includes(p)).length;
  const listed = (c: TodayCard) => todayListed(c, words);
  const order = todayCardOrder(s).filter(listed).join() === TODAY_CARDS.filter(listed).join() ? TODAY_TEXT.usual : TODAY_TEXT.yours;
  return `${order}, ${hidden ? `${hidden} hidden` : TODAY_TEXT.allShown}`;
}

/**
 * The line under Lists in To do: "All lists", "None", the one list's name, or how many. A list chosen that the hub no
 * longer knows still counts.
 */
export function todoListsSummary(s: TodaySetting, lists: readonly KeptList[]): string {
  const chosen = todayTodoLists(s);
  if (!chosen) return TODAY_TEXT.allLists;
  if (!chosen.length) return "None";
  if (chosen.length > 1) return `${chosen.length} lists`;
  return chosen[0] === NO_LIST ? TODAY_TEXT.noList : (lists.find((l) => listChosen(chosen, l))?.title ?? "1 list");
}

/**
 * Theme, Today: the line at the top with its switch, then the cards in their order, each with a switch, a handle to
 * drag it by, and Move up and Move down for the keyboard, then Work tasks on Today (while work is set up) and which
 * lists fill To do. Saved to the feel setting at
 * once, so every device follows.
 */
export function TodayPartsPage() {
  const lists = useSourceLists();
  const workOn = useWorkOn();
  const workTasks = useEntities("task", (e) => e.space === "work");
  const work = useMemo(() => workSetUp(workOn, workTasks.length > 0, lists.some((l) => l.space === "work")), [workOn, workTasks, lists]);
  const { on } = useModules();
  return <TodayParts saved={useFeel().today} edit={(next) => updateFeel({ today: next })} lists={lists} work={work} words={on("words")} />;
}

/**
 * The page itself, for the setting `saved`; `edit` keeps a change. `lists` are the Reminders lists the hub knows;
 * `work`, whether work is set up (`workSetUp`), offers Work tasks on Today, which is also offered while it is off so it
 * can be turned on again. `words`, whether module `words` is on, lists Word of the day.
 */
export function TodayParts({ saved, edit, lists = [], work = false, words = false }: { saved: TodaySetting; edit: (next: TodaySetting) => void; lists?: readonly KeptList[]; work?: boolean; words?: boolean }) {
  /** The card being dragged and the order it would leave, drawn while the drag lasts. */
  const [drag, setDrag] = useState<{ card: TodayCard; order: TodayCard[] } | null>(null);
  const rows = useRef(new Map<TodayCard, HTMLLIElement>());
  /** The cards listed, in their order; a card not listed keeps its place when the others move (`withUnlisted`). */
  const listed = todayCardOrder(saved).filter((c) => todayListed(c, words));
  const cards = drag?.order ?? listed;
  /** Move a listed card to a place among the listed cards. */
  const moveTo = (card: TodayCard, to: number) => {
    const order = listed.filter((c) => c !== card);
    order.splice(to, 0, card);
    edit(todayWithOrder(saved, withUnlisted(todayCardOrder(saved), order)));
  };

  const shown = (p: TodayPart) => !saved.hidden.includes(p);

  // A drag follows the pointer (a finger too: the handle takes no scrolling), and the card takes the place of the
  // cards whose middles it passes. It is saved when the pointer lets go. The window hears the pointer: the row moves
  // in the page while it is dragged, which can cost the handle its hold on the pointer.
  const latest = useRef({ drag, saved, edit });
  latest.current = { drag, saved, edit };
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: globalThis.PointerEvent) => {
      const d = latest.current.drag;
      if (!d) return;
      const others = d.order.filter((c) => c !== d.card);
      const at = others.filter((c) => {
        const r = rows.current.get(c)?.getBoundingClientRect();
        return r ? r.top + r.height / 2 < e.clientY : false;
      }).length;
      const order = [...others];
      order.splice(at, 0, d.card);
      if (order.join() !== d.order.join()) setDrag({ card: d.card, order });
    };
    const up = () => {
      const { drag: d, saved: s, edit: keep } = latest.current;
      const all = todayCardOrder(s);
      const next = d ? withUnlisted(all, d.order) : all;
      if (next.join() !== all.join()) keep(todayWithOrder(s, next));
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging]);
  const down = (card: TodayCard) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDrag({ card, order: listed });
  };

  const row = (p: TodayPart, i: number) => {
    const { name, holds } = TODAY_PART_TEXT[p];
    const card = p === TODAY_TOP ? null : (p as TodayCard);
    return (
      <li
        key={p}
        ref={(el) => {
          if (card && el) rows.current.set(card, el);
          else if (card) rows.current.delete(card);
        }}
        className={`item today-part${shown(p) ? "" : " off"}${drag?.card === p ? " dragging" : ""}`}
      >
        {card && (
          <span
            className="grip"
            aria-hidden="true"
            title={TODAY_TEXT.drag}
            onPointerDown={down(card)}
          >
            {"⠿"}
          </span>
        )}
        <label className="today-part-label">
          <input type="checkbox" checked={shown(p)} onChange={(e) => edit(todayWithShown(saved, p, e.target.checked))} />
          <span className="body">
            <span className="t">{name}</span>
            <span className="meta">{holds}</span>
          </span>
        </label>
        {card && (
          <span className="moves">
            <button type="button" className="ghost small" aria-label={`${TODAY_TEXT.moveUp}: ${name}`} title={TODAY_TEXT.moveUp} disabled={i === 0} onClick={() => moveTo(card, i - 1)}>
              <span aria-hidden="true">&#9650;</span>
            </button>
            <button type="button" className="ghost small" aria-label={`${TODAY_TEXT.moveDown}: ${name}`} title={TODAY_TEXT.moveDown} disabled={i === cards.length - 1} onClick={() => moveTo(card, i + 1)}>
              <span aria-hidden="true">&#9660;</span>
            </button>
          </span>
        )}
      </li>
    );
  };

  return (
    <SubPage path="/settings/theme/today">
      <div className="muted small">{TODAY_TEXT.intro}</div>
      <section className="col">
        <h2 className="settings-h">{TODAY_TEXT.top}</h2>
        <ul className="list rows today-parts">{row(TODAY_TOP, 0)}</ul>
        <div className="muted small">{TODAY_TEXT.topNote}</div>
      </section>
      <section className="col">
        <h2 className="settings-h" id="today-cards-h">{TODAY_TEXT.cards}</h2>
        <ol className={`list rows today-parts${dragging ? " dragging" : ""}`} aria-labelledby="today-cards-h">{cards.map((c, i) => row(c, i))}</ol>
        <div className="muted small">{TODAY_TEXT.drag} {TODAY_TEXT.wide}</div>
      </section>
      {(work || !todayTodoWork(saved)) && (
        <section className="col">
          <ul className="list rows today-parts">
            <li className="item today-part">
              <label className="today-part-label">
                <input type="checkbox" checked={todayTodoWork(saved)} onChange={(e) => edit(todayWithTodoWork(saved, e.target.checked))} />
                <span className="body">
                  <span className="t">{TODAY_TEXT.todoWork}</span>
                  <span className="meta">{TODAY_TEXT.todoWorkNote}</span>
                </span>
              </label>
            </li>
          </ul>
        </section>
      )}
      <TodoLists saved={saved} edit={edit} lists={lists} />
      <div className="row">
        <button
          type="button"
          disabled={isDefaultToday(saved)}
          onClick={() => {
            if (!confirm(TODAY_TEXT.resetAsk)) return;
            setDrag(null);
            // The parts and their order: which lists fill To do, and whether Work shows there, are choices of their own,
            // and stay.
            edit({
              ...defaultToday(),
              ...(saved.todo_lists !== undefined ? { todo_lists: saved.todo_lists } : {}),
              ...(saved.todo_work !== undefined ? { todo_work: saved.todo_work } : {}),
            });
          }}
        >
          {TODAY_TEXT.reset}
        </button>
      </div>
    </SubPage>
  );
}

/**
 * Lists in To do (gnomecannon/aeneas#28): All lists, or Only these lists with a box for each list that is on and one for
 * the tasks in no list (ListBoxes).
 */
function TodoLists({ saved, edit, lists }: { saved: TodaySetting; edit: (next: TodaySetting) => void; lists: readonly KeptList[] }) {
  const chosen = todayTodoLists(saved);
  return (
    <section className="col">
      <h2 className="settings-h" id="today-todo-h">{TODAY_TEXT.todoLists}</h2>
      <div className="muted small">{TODAY_TEXT.todoListsNote}</div>
      <ul className="list rows today-parts" role="radiogroup" aria-labelledby="today-todo-h">
        <li className="item today-part">
          <label className="today-part-label">
            <input type="radio" name="today-todo-lists" checked={chosen === null} onChange={() => edit(todayWithTodoLists(saved, null))} />
            <span className="body"><span className="t">{TODAY_TEXT.allLists}</span></span>
          </label>
        </li>
        <li className="item today-part">
          <label className="today-part-label">
            <input type="radio" name="today-todo-lists" checked={chosen !== null} onChange={() => edit(todayWithTodoLists(saved, chosen ?? []))} />
            <span className="body"><span className="t">{TODAY_TEXT.chosenLists}</span></span>
          </label>
        </li>
      </ul>
      {chosen !== null && <ListBoxes chosen={chosen} lists={lists} label={TODAY_TEXT.chosenLists} onChange={(next) => edit(todayWithTodoLists(saved, next))} />}
    </section>
  );
}
