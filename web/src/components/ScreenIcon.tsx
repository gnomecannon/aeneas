import type { ReactNode } from "react";
import { BAR_ACTION_PREFIX } from "@everythingapp/shared";

/**
 * One small line drawing for each screen, by its bar id (packages/shared `BAR_SCREENS`), for the phone's bottom bar
 * and the page that edits it. Each means what the Apple apps' symbol for that screen means (`Section.symbol`): a sun
 * for Today, a tray for Unsorted Info, a paw for the pet. Drawn on a 24 by 24 grid in the color of the words around
 * them.
 */
const dot = (x: number, y: number) => `M${x} ${y}h.01`;

export const SCREEN_ICONS: Record<string, ReactNode> = {
  today: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M2.5 12h2M19.5 12h2M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>,
  assistant: <><path d="M4.5 4h8A1.5 1.5 0 0 1 14 5.5v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V12h-.5A1.5 1.5 0 0 1 3 10.5v-5A1.5 1.5 0 0 1 4.5 4z" /><path d="M17 9h2.5A1.5 1.5 0 0 1 21 10.5v5a1.5 1.5 0 0 1-1.5 1.5H19v2.5L16 17h-4.5a1.5 1.5 0 0 1-1.4-1" /></>,
  capture: <><path d="M11 4.5H5.5A1.5 1.5 0 0 0 4 6v12.5A1.5 1.5 0 0 0 5.5 20H18a1.5 1.5 0 0 0 1.5-1.5V13" /><path d="M17.8 3.2a1.9 1.9 0 0 1 2.7 2.7L12 14.4l-3.4.7.7-3.4z" /></>,
  library: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20.5 20.5l-4.9-4.9" /></>,
  inbox: <><path d="M3 13.5L5.6 5.5a1 1 0 0 1 1-.7h10.8a1 1 0 0 1 1 .7l2.6 8V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" /><path d="M3 13.5h5l1.2 2.5h5.6l1.2-2.5h5" /></>,
  tasks: <path d="M3.5 6.2l1.6 1.6 2.9-3.1M11.5 6.5h9M3.5 12.2l1.6 1.6 2.9-3.1M11.5 12.5h9M3.5 18.2l1.6 1.6 2.9-3.1M11.5 18.5h9" />,
  week: <><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  renewals: <path d="M20 11.5A8 8 0 0 0 5.6 7M4.5 3.5V7H8M4 12.5A8 8 0 0 0 18.4 17M19.5 20.5V17H16" />,
  dashboard: <path d="M4 4v16h16.5M7.5 15.5l3.5-4.5 3 2.5L19 8" />,
  notes: <><path d="M7 3h7l4.5 4.5V19.5A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z" /><path d="M14 3v4.5h4.5M9 12.5h6M9 16h6" /></>,
  memory: <><path d="M12 5.5A3 3 0 0 0 6.4 4.3 3.2 3.2 0 0 0 4 9a3.3 3.3 0 0 0 .3 5.3A3.2 3.2 0 0 0 7.5 18.8 2.7 2.7 0 0 0 12 17.5z" /><path d="M12 5.5a3 3 0 0 1 5.6-1.2A3.2 3.2 0 0 1 20 9a3.3 3.3 0 0 1-.3 5.3 3.2 3.2 0 0 1-3.2 4.5A2.7 2.7 0 0 1 12 17.5" /><path d="M8.5 10.5c1.3 0 2.3.6 2.3 1.7M15.5 9c-1.3 0-2.3.7-2.3 1.8" /></>,
  people: <><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5M15.5 5.1a3.2 3.2 0 0 1 0 5.8M17.5 14.9c2.1.8 3.5 2.7 3.5 5.1" /></>,
  reference: <><path d="M6.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6.5A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3z" /><path d="M8.5 3v18M12 8h4M12 11.5h4" /></>,
  // Instant actions: a bolt in a circle, as the Apple apps' bolt.circle.
  actions: <><circle cx="12" cy="12" r="8.5" /><path d="M12.9 6.8L8.8 12.6h3.4l-1 4.6 4-5.8h-3.4z" /></>,
  ops: <><rect x="3.5" y="3.5" width="17" height="5" rx="1.2" /><rect x="3.5" y="9.5" width="17" height="5" rx="1.2" /><rect x="3.5" y="15.5" width="17" height="5" rx="1.2" /><path d={`${dot(7, 6)}${dot(7, 12)}${dot(7, 18)}`} /></>,
  sensors: <><path d="M10 5a2 2 0 0 1 4 0v8.6a4 4 0 1 1-4 0z" /><path d="M12 9.5v6" /><path d={dot(12, 16.8)} /></>,
  projects: <path d="M3.5 20.5l8.8-8.8M10.3 7.7l4.2-4.2 6 6-4.2 4.2z" />,
  procedures: <path d="M4.3 5.6l1.5-1v4.6M4.2 14.8a1.4 1.4 0 0 1 2.7.5c0 1.2-2.7 2-2.7 3.5H7M11 6.5h9.5M11 16.8h9.5" />,
  music: <><path d="M9 17.5V5.5l10-2v12" /><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="16.5" cy="15.5" r="2.5" /></>,
  wiki: <><rect x="3.5" y="4" width="4.5" height="16" rx="1" /><rect x="9.75" y="4" width="4.5" height="16" rx="1" /><rect x="16" y="4" width="4.5" height="16" rx="1" /><path d="M3.5 8H8M9.75 8h4.5M16 8h4.5" /></>,
  images: <><rect x="3" y="7" width="15" height="12.5" rx="1.5" /><path d="M6.5 4h13A1.5 1.5 0 0 1 21 5.5v10.5M3.5 16.5l4-4 3 3 2.5-2 4.5 4.5" /><path d={dot(8, 10.5)} /></>,
  quiz: <><path d="M5.5 3.5h13A1.5 1.5 0 0 1 20 5v9.5a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 4v-4h-1A1.5 1.5 0 0 1 4 14.5V5a1.5 1.5 0 0 1 1.5-1.5z" /><path d="M10 8a2 2 0 1 1 3 1.7c-.7.4-1 .8-1 1.5" /><path d={dot(12, 13.3)} /></>,
  health: <path d="M12 20.5s-8-4.6-8-10.4a4.4 4.4 0 0 1 8-2.5 4.4 4.4 0 0 1 8 2.5c0 5.8-8 10.4-8 10.4z" />,
  logs: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="M9.3 12.3s-2.8-1.6-2.8-3.6a1.5 1.5 0 0 1 2.8-.8 1.5 1.5 0 0 1 2.8.8c0 2-2.8 3.6-2.8 3.6zM14.5 8.5H17M14.5 11.5H17M7 16h10" /></>,
  pet: <><path d="M12 12.5c-2.5 0-5 2.2-5 4.6 0 1.7 1.3 2.4 2.6 2.4 1 0 1.6-.5 2.4-.5s1.4.5 2.4.5c1.3 0 2.6-.7 2.6-2.4 0-2.4-2.5-4.6-5-4.6z" /><ellipse cx="6" cy="10.5" rx="1.5" ry="2" /><ellipse cx="9.5" cy="6" rx="1.5" ry="2" /><ellipse cx="14.5" cy="6" rx="1.5" ry="2" /><ellipse cx="18" cy="10.5" rx="1.5" ry="2" /></>,
  food: <path d="M6 3v5a3 3 0 0 0 6 0V3M9 3v18M17.5 21V3c-2 1.5-3.2 4.5-3.2 8.5h3.2" />,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 7.5L12 13.5l8.5-6" /></>,
  lists: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="M8 12.5l3 3 5.5-6.5" /></>,
  games: <><path d="M7.5 7h9a5 5 0 0 1 4.9 4l.9 4.5a2.6 2.6 0 0 1-4.6 2.1L15.5 15h-7l-2.2 2.6a2.6 2.6 0 0 1-4.6-2.1l.9-4.5A5 5 0 0 1 7.5 7z" /><path d={`M7.5 9.8v3M6 11.3h3${dot(15.5, 10.5)}${dot(17.5, 12.5)}`} /></>,
  films: <><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M8 4v16M16 4v16M3.5 9H8M3.5 15H8M16 9h4.5M16 15h4.5" /></>,
  // Headphones: what you listen to (the Apple apps' symbol is headphones too). Song ideas keep the note.
  listening: <><path d="M4 16.5v-4a8 8 0 0 1 16 0v4" /><rect x="3.5" y="14" width="4" height="6.5" rx="1.5" /><rect x="16.5" y="14" width="4" height="6.5" rx="1.5" /></>,
  calc: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d={`M8.5 7.5h7${dot(8.5, 12)}${dot(12, 12)}${dot(15.5, 12)}${dot(8.5, 16.5)}${dot(12, 16.5)}${dot(15.5, 16.5)}`} /></>,
  status: <path d="M3 12h4l2.5-6.5 4 13 2.5-6.5h5" />,
};

/**
 * The icons an instant action may have (packages/shared `INSTANT_ICONS`; the Apple apps draw each with an SF Symbol of
 * the same meaning), on the same grid, for its bar place, its row and its sheet.
 */
export const INSTANT_ICON_DRAWINGS: Record<string, ReactNode> = {
  bolt: <path d="M13.5 2.8L5.5 13.3h5.8l-1 7.9 8.2-10.6h-5.9z" />,
  power: <><path d="M12 3.5v8" /><path d="M7.3 6.6a7.5 7.5 0 1 0 9.4 0" /></>,
  play: <path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11-7.2a.8.8 0 0 0 0-1.4l-11-7.2a.8.8 0 0 0-1.2.7z" />,
  stop: <rect x="5.5" y="5.5" width="13" height="13" rx="2" />,
  restart: <><path d="M4.5 12a7.5 7.5 0 1 0 2.3-5.4" /><path d="M4.5 3.8v4.4h4.4" /></>,
  trash: <path d="M4 6.5h16M9.5 6.5V4.2h5v2.3M6.3 6.5l.9 12.7a1.6 1.6 0 0 0 1.6 1.5h6.4a1.6 1.6 0 0 0 1.6-1.5l.9-12.7M10 10.5v6.2M14 10.5v6.2" />,
  shield: <path d="M12 3l7.5 2.8v5.6c0 4.5-3.1 8.1-7.5 9.6-4.4-1.5-7.5-5.1-7.5-9.6V5.8z" />,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M7 9.5l3 2.5-3 2.5M12.5 15h4.5" /></>,
};

/** A screen nobody drew yet (a newer hub's): a plain rounded square, so the place still has something to press. */
const UNKNOWN = <rect x="4" y="4" width="16" height="16" rx="3" />;

/**
 * A screen's icon by its bar id; `action` draws an instant action's own icon instead (a bar place holding one). An
 * action's place whose action is gone draws the Instant actions screen's icon.
 */
export function ScreenIcon({ id, action }: { id: string; action?: string | null }) {
  const drawing = action ? INSTANT_ICON_DRAWINGS[action] ?? INSTANT_ICON_DRAWINGS.bolt : id.startsWith(BAR_ACTION_PREFIX) ? SCREEN_ICONS.actions : SCREEN_ICONS[id];
  return (
    <svg className="screen-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {drawing ?? UNKNOWN}
    </svg>
  );
}

/** An instant action's icon on its own (its row, its sheet), in the color of the words around it. */
export function ActionIcon({ icon, className }: { icon: string; className?: string }) {
  return (
    <svg className={`action-icon${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {INSTANT_ICON_DRAWINGS[icon] ?? INSTANT_ICON_DRAWINGS.bolt}
    </svg>
  );
}
