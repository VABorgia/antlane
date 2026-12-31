export const SIDEBAR_COLLAPSED_STORAGE_KEY = "antlane.sidebar.collapsed";
export const SIDEBAR_WIDTH_STORAGE_KEY = "antlane.sidebar.width";
export const SIDEBAR_MIN_WIDTH = 232;
export const SIDEBAR_DEFAULT_WIDTH = 232;
export const SIDEBAR_MAX_WIDTH = 360;
export const SIDEBAR_MIN_WORKSPACE_WIDTH = 668; // MIN_WINDOW_WIDTH (900) - SIDEBAR_MIN_WIDTH (232): preserves baseline table width
export const SIDEBAR_KEYBOARD_STEP = 16;
export const SIDEBAR_KEYBOARD_SHIFT_STEP = 32;

export function resolveMaxSidebarWidth(viewportWidth?: number | null): number {
  if (
    typeof viewportWidth === "number" &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0
  ) {
    const viewportLimit = Math.floor(
      viewportWidth - SIDEBAR_MIN_WORKSPACE_WIDTH,
    );
    return Math.max(
      SIDEBAR_MIN_WIDTH,
      Math.min(SIDEBAR_MAX_WIDTH, viewportLimit),
    );
  }
  return SIDEBAR_MAX_WIDTH;
}

export function clampSidebarWidth(
  width: number,
  viewportWidth?: number | null,
): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  const maxWidth = resolveMaxSidebarWidth(viewportWidth);
  return Math.min(maxWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

export function clampSidebarWidthToRange(
  width: number,
  minWidth: number,
  maxWidth: number,
): number {
  if (!Number.isFinite(width)) return minWidth;
  const hi = Math.max(minWidth, maxWidth);
  return Math.min(hi, Math.max(minWidth, Math.round(width)));
}

export function readStoredSidebarWidth(
  storage?: Pick<Storage, "getItem"> | null,
): number {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return SIDEBAR_DEFAULT_WIDTH;
    const raw = target.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw.trim() === "") return SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return SIDEBAR_DEFAULT_WIDTH;
    return clampSidebarWidth(parsed);
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

export function writeStoredSidebarWidth(
  width: number,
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
    target.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(width)));
  } catch {
    // ignore storage access issues
  }
}

export function applySidebarWidth(
  width: number,
  root?: HTMLElement | null,
): void {
  const target =
    root !== undefined
      ? root
      : typeof document !== "undefined"
        ? document.documentElement
        : null;
  if (!target) return;
  target.style.setProperty("--sidebar-width", `${clampSidebarWidth(width)}px`);
}

export interface SidebarResizeSession {
  pointerId: number;
  startX: number;
  startWidth: number;
  latestWidth: number;
  moved: boolean;
}

export type SidebarResizeEndReason =
  | "commit"
  | "cancel"
  | "collapse"
  | "unmount";

export type SidebarResizeEndResult =
  | { action: "commit"; width: number }
  | { action: "cancel"; width: number }
  | { action: "noop" };

export function resolveSidebarResizeEnd(
  session: SidebarResizeSession,
  reason: SidebarResizeEndReason,
): SidebarResizeEndResult {
  if (!session.moved) {
    return { action: "noop" };
  }
  if (reason === "commit") {
    return { action: "commit", width: session.latestWidth };
  }
  return { action: "cancel", width: session.startWidth };
}

export function resolveSidebarResizeKeyboardWidth(
  key: string,
  currentWidth: number,
  minWidth: number,
  maxWidth: number,
  shiftKey = false,
): number | null {
  const step = shiftKey ? SIDEBAR_KEYBOARD_SHIFT_STEP : SIDEBAR_KEYBOARD_STEP;
  switch (key) {
    case "ArrowRight":
      return clampSidebarWidthToRange(currentWidth + step, minWidth, maxWidth);
    case "ArrowLeft":
      return clampSidebarWidthToRange(currentWidth - step, minWidth, maxWidth);
    case "Home":
      return minWidth;
    case "End":
      return Math.max(minWidth, maxWidth);
    default:
      return null;
  }
}

export type SidebarResizeKeyboardAction =
  | { action: "commit"; width: number }
  | { action: "reset" }
  | { action: "noop" };

export function resolveSidebarResizeKeyboardAction(
  key: string,
  currentWidth: number,
  minWidth: number,
  maxWidth: number,
  shiftKey = false,
): SidebarResizeKeyboardAction | null {
  const next = resolveSidebarResizeKeyboardWidth(
    key,
    currentWidth,
    minWidth,
    maxWidth,
    shiftKey,
  );
  if (next === null) return null;
  if (key === "Home") {
    return { action: "reset" };
  }
  if (next === Math.round(currentWidth)) {
    return { action: "noop" };
  }
  return { action: "commit", width: next };
}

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
