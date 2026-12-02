import { isAndroid, isTauri } from "../tauri/bridge";
import { isMacBrowser } from "./platform";

/**
 * Whether to mention keyboard shortcuts (Ctrl+Enter sends): not on Android or any touch-only screen (a phone or a
 * tablet in a browser), where there is no keyboard to press them on.
 */
export function showKeyboardHints(): boolean {
  if (isAndroid) return false;
  try { return !window.matchMedia("(hover: none) and (pointer: coarse)").matches; } catch { return true; }
}

/**
 * The send and save shortcut as this keyboard names it: Command-Return on a Mac, as the Apple apps say, else
 * Ctrl+Enter. Both keys work everywhere; only the words differ.
 */
export function enterShortcut(mac = macKeyboard()): string {
  return mac ? "Command-Return" : "Ctrl+Enter";
}

function macKeyboard(): boolean {
  try { return isMacBrowser(navigator.userAgent, isTauri); } catch { return false; }
}
