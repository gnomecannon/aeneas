import { useEffect, useState } from "react";
import { engine } from "../sync/engine";

/**
 * Whether the hub's work space is on (Settings, Accounts, Work): null until the hub answers, and while it cannot be
 * reached. `workSetUp` in packages/shared then goes by whether any task or list is in Work, as Tasks does.
 */
export function useWorkOn(): boolean | null {
  const [workOn, setWorkOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    engine.client?.workSpace().then((w) => live && setWorkOn(w.enabled), () => live && setWorkOn(null));
    return () => {
      live = false;
    };
  }, []);
  return workOn;
}
