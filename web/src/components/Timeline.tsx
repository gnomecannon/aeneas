import { wholeDay, type TimelineItem } from "../lib/planner";
import { fmtTime } from "../lib/time";
import { durationWords } from "@everythingapp/shared";
import { linkFor } from "../lib/links";
import { useFeel } from "../feel/store";
import { eventColorStyle } from "../lib/eventColor";

/**
 * One day as a vertical list in time order: blocks, commitments (blackouts hatched), events,
 * reminders inline at their times, free slots as quiet rows with a small Schedule, and the
 * current time marker. Used by Today and by Week on phones.
 */
export function Timeline({ items, onSchedule, onUnschedule, scheduleLabel = "Schedule" }: { items: TimelineItem[]; onSchedule?: (start: string, hours: number) => void; onUnschedule?: (taskId: string) => void; scheduleLabel?: string }) {
  const feel = useFeel();
  if (!items.length) return <div className="muted small">Nothing planned.</div>;
  // Only a day that holds now has a past: on another day (Week on a phone) nothing is marked as over.
  const nowAt = items.find((it) => it.kind === "now")?.start;
  const past = (end: string) => (nowAt && Date.parse(end) <= Date.parse(nowAt) ? " past" : "");
  return (
    <div className="timeline">
      {items.map((it) => {
        switch (it.kind) {
          case "now":
            return (
              <div key={it.key} className="tl-now" aria-label={`Now, ${fmtTime(it.start)}`}>
                <span className="time">{fmtTime(it.start)}</span>
                <span className="line" />
              </div>
            );
          case "reminder":
            return (
              <div key={it.key} className={`tl-item reminder${past(it.start)}`}>
                <span className="time">{fmtTime(it.start)}</span>
                <span>
                  <span className="dot" aria-hidden="true" /> <a href={linkFor("reminder", it.id)}>{it.title}</a>
                </span>
              </div>
            );
          case "block":
            return (
              <div key={it.key} className={`tl-item block ${it.status}${past(it.end)}`}>
                <span className="time">
                  {fmtTime(it.start)}
                  <br />
                  {fmtTime(it.end)}
                </span>
                <span className="body">
                  <a href={linkFor("task", it.task_id)} className="t">
                    {it.title}
                  </a>
                  <span className="meta">
                    <span>{it.status}</span>
                    {onUnschedule && (
                      <button className="ghost small" onClick={() => onUnschedule(it.task_id)} aria-label={`Unschedule ${it.title}`}>
                        unschedule
                      </button>
                    )}
                  </span>
                </span>
              </div>
            );
          case "commitment":
            return (
              <div key={it.key} className={`tl-item ${it.type}${past(it.end)}`}>
                <span className="time">
                  {/* A rule for the whole day (a custody week) read "12:00 AM 12:00 AM". */}
                  {wholeDay(it) ? "All day" : (
                    <>
                      {fmtTime(it.start)}
                      <br />
                      {fmtTime(it.end)}
                    </>
                  )}
                </span>
                <span className="body">
                  <span className="t">{it.title}</span>
                  <span className="meta">{it.type}</span>
                </span>
              </div>
            );
          case "event":
            return (
              <div key={it.key} className={`tl-item event${it.all_day ? "" : past(it.end)}`} style={it.fields ? eventColorStyle(it.fields, feel.calendars) : undefined}>
                <span className="time">
                  {it.all_day ? "All day" : (
                    <>
                      {fmtTime(it.start)}
                      <br />
                      {fmtTime(it.end)}
                    </>
                  )}
                </span>
                <span className="body">
                  <span className="t">{it.title}</span>
                  <span className="meta">event{it.location ? `, ${it.location}` : ""}</span>
                </span>
              </div>
            );
          case "free":
            // Quiet, as in Fantastical and Google Calendar: gray words and a small Schedule, never louder than an event.
            return (
              <div key={it.key} className="tl-item free">
                <span className="time">
                  {fmtTime(it.start)}
                  <br />
                  {fmtTime(it.end)}
                </span>
                <span className="body row between">
                  <span className="muted small">Free, {durationWords(it.hours * 3_600_000)}</span>
                  {onSchedule && (
                    <button className="ghost small schedule" onClick={() => onSchedule(it.start, 3)} aria-label={`Schedule here, ${fmtTime(it.start)}`}>
                      <span aria-hidden="true">+ </span>
                      {scheduleLabel}
                    </button>
                  )}
                </span>
              </div>
            );
        }
      })}
    </div>
  );
}
