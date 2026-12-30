export type WorkspaceWidthMode = "narrow" | "medium" | "wide";

export const WORKSPACE_WIDTH_STORAGE_KEY = "antlane.workspace_width";
export const DEFAULT_WORKSPACE_WIDTH_MODE: WorkspaceWidthMode = "medium";

export const WORKSPACE_MAX_WIDTH_MAP: Record<WorkspaceWidthMode, string> = {
  narrow: "1000px",
  medium: "1200px",
  wide: "100%",
};

export function isWorkspaceWidthMode(
  value: unknown,
): value is WorkspaceWidthMode {
  return value === "narrow" || value === "medium" || value === "wide";
}

export function resolveWorkspaceMaxWidth(mode: WorkspaceWidthMode): string {
  return WORKSPACE_MAX_WIDTH_MAP[mode];
}

export function readStoredWorkspaceWidth(
  storage?: Pick<Storage, "getItem"> | null,
): WorkspaceWidthMode {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return DEFAULT_WORKSPACE_WIDTH_MODE;
    const raw = target.getItem(WORKSPACE_WIDTH_STORAGE_KEY);
    return isWorkspaceWidthMode(raw) ? raw : DEFAULT_WORKSPACE_WIDTH_MODE;
  } catch {
    return DEFAULT_WORKSPACE_WIDTH_MODE;
  }
}

export function writeStoredWorkspaceWidth(
  mode: WorkspaceWidthMode,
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
    target.setItem(WORKSPACE_WIDTH_STORAGE_KEY, mode);
  } catch {
    // ignore storage access issues
  }
}

export function applyWorkspaceWidth(
  mode: WorkspaceWidthMode,
  root?: HTMLElement | null,
): void {
  const target =
    root !== undefined
      ? root
      : typeof document !== "undefined"
        ? document.documentElement
        : null;
  if (!target) return;
  target.dataset.workspaceWidth = mode;
}
