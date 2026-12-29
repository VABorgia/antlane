export const SIDEBAR_COLLAPSED_STORAGE_KEY = "antlane.sidebar.collapsed";

export function readStoredSidebarCollapsed(
  storage?: Pick<Storage, "getItem"> | null,
): boolean {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return false;
    return target.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeStoredSidebarCollapsed(
  collapsed: boolean,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return;
    target.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? "true" : "false");
  } catch {
    // ignore storage access issues
  }
}

export interface ShortcutKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  target?: EventTarget | null;
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === "string") {
    const tag = el.tagName.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }
  return false;
}

/**
 * Returns true when `ev` represents `Ctrl+B` / `Cmd+B` outside editable fields.
 */
export function shouldHandleSidebarToggleShortcut(
  ev: ShortcutKeyEventLike,
): boolean {
  if (ev.repeat) return false;
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return false;
  if (ev.key.toLowerCase() !== "b") return false;
  return !isEditableTarget(ev.target);
}
