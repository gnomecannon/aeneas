import type { ReactNode } from "react";
import { SCREEN_ICONS } from "./ScreenIcon";

/**
 * A screen or section with nothing in it yet, drawn as Things and Todoist draw theirs: a quiet line drawing (a screen's
 * own icon from ScreenIcon), a one-line title, an optional line of help, and an optional button or form under it. The
 * Apple apps' `EmptyState` with a symbol is the same.
 */
export function EmptyState({ icon, title, help, action, children }: {
  /** A screen id from SCREEN_ICONS ("notes", "people"), or a drawing of its own on the same 24 by 24 grid. */
  icon?: string | ReactNode;
  title: string;
  help?: ReactNode;
  action?: { label: string; onClick: () => void };
  /** Anything more under the help, such as a form (People's add a person). */
  children?: ReactNode;
}) {
  const drawing = typeof icon === "string" ? SCREEN_ICONS[icon] : icon;
  return (
    <div className="empty-state">
      {drawing && (
        <svg className="empty-icon" viewBox="0 0 24 24" width="40" height="40" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          {drawing}
        </svg>
      )}
      <div className="empty-title">{title}</div>
      {help && <div className="empty-help">{help}</div>}
      {action && <button className="primary" onClick={action.onClick}>{action.label}</button>}
      {children}
    </div>
  );
}
