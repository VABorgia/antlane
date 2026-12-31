import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import type { ResolvedTheme, ThemeMode, ThemePalette } from "./types";

export const THEME_STORAGE_KEY = "antlane.theme_mode";
export const THEME_PALETTE_STORAGE_KEY = "antlane.theme_palette";
export const DEFAULT_THEME_PALETTE: ThemePalette = "default";

export const BUILTIN_THEME_PALETTES = [
  { id: "default", labelKey: "theme.paletteDefault" },
  { id: "atelier", labelKey: "theme.paletteAtelier" },
] as const;

export function isThemePalette(value: unknown): value is ThemePalette {
  return value === "default" || value === "atelier";
}

export function normalizeThemePalette(value: unknown): ThemePalette {
  return isThemePalette(value) ? value : DEFAULT_THEME_PALETTE;
}

export function readStoredThemePaletteOrNull(
  storage?: Pick<Storage, "getItem"> | null,
): ThemePalette | null {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return null;
    const raw = target.getItem(THEME_PALETTE_STORAGE_KEY);
    return isThemePalette(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function getStoredThemePalette(
  storage?: Pick<Storage, "getItem"> | null,
): ThemePalette {
  const stored = readStoredThemePaletteOrNull(storage);
  if (stored !== null) return stored;
  if (typeof window !== "undefined") {
    const injected = (window as { __ANTLANE_PALETTE__?: unknown })
      .__ANTLANE_PALETTE__;
    if (isThemePalette(injected)) {
      return injected;
    }
  }
  return DEFAULT_THEME_PALETTE;
}

export function applyThemePalette(
  palette: ThemePalette,
  root?: HTMLElement | null,
): void {
  const target =
    root !== undefined
      ? root
      : typeof document !== "undefined"
        ? document.documentElement
        : null;
  if (!target) return;
  if (palette === DEFAULT_THEME_PALETTE) {
    delete target.dataset.palette;
  } else {
    target.dataset.palette = palette;
  }
}

export function getStoredThemeMode(): ThemeMode {
  try {
    const raw =
      localStorage.getItem(THEME_STORAGE_KEY) ??
      localStorage.getItem("agentwall.theme_mode");
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // ignore storage access issues
  }
  return "system";
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "dark";
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === "system" ? getSystemTheme() : mode;
}

const resolvedThemeListeners = new Set<() => void>();
let currentResolvedTheme: ResolvedTheme = resolveTheme(getStoredThemeMode());

export function subscribeResolvedTheme(listener: () => void): () => void {
  resolvedThemeListeners.add(listener);
  return () => {
    resolvedThemeListeners.delete(listener);
  };
}

export function getResolvedThemeSnapshot(): ResolvedTheme {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "light" || attr === "dark") {
      return attr;
    }
  }
  return currentResolvedTheme;
}

export function applyResolvedTheme(theme: ResolvedTheme): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }
  currentResolvedTheme = theme;
  for (const listener of resolvedThemeListeners) {
    listener();
  }
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedThemeSnapshot,
    () => currentResolvedTheme,
  );
}

export function useTheme() {
  const [themeMode, setThemeMode] = useState<ThemeMode>(getStoredThemeMode);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const [themePalette, setThemePaletteState] = useState<ThemePalette>(
    () => getStoredThemePalette(),
  );
  const shouldPersistPaletteRef = useRef<boolean>(
    readStoredThemePaletteOrNull() !== null,
  );

  const setThemePalette = useCallback((next: ThemePalette) => {
    shouldPersistPaletteRef.current = true;
    setThemePaletteState(normalizeThemePalette(next));
  }, []);

  const resolvedTheme: ResolvedTheme =
    themeMode === "system" ? systemTheme : themeMode;

  useEffect(() => {
    let cancelled = false;
    api
      .isWindowMicaActive()
      .then((active) => {
        if (cancelled) return;
        if (active) {
          document.documentElement.dataset.mica = "on";
        } else {
          delete document.documentElement.dataset.mica;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (readStoredThemePaletteOrNull() !== null) return;
    let cancelled = false;
    api
      .getUiPrefs()
      .then((prefs) => {
        if (
          cancelled ||
          shouldPersistPaletteRef.current ||
          !isThemePalette(prefs.theme_palette)
        ) {
          return;
        }
        try {
          localStorage.setItem(THEME_PALETTE_STORAGE_KEY, prefs.theme_palette);
        } catch {
          // ignore storage access issues
        }
        setThemePaletteState(prefs.theme_palette);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    applyThemePalette(themePalette);
    if (!shouldPersistPaletteRef.current) return;
    try {
      localStorage.setItem(THEME_PALETTE_STORAGE_KEY, themePalette);
    } catch {
      // ignore storage access issues
    }
    api.setWindowThemePalette(themePalette).catch(() => {});
  }, [themePalette]);

  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    let cancelled = false;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // ignore storage access issues
    }
    api
      .setWindowTheme(themeMode)
      .then((actual) => {
        if (!cancelled && themeMode === "system" && (actual === "light" || actual === "dark")) {
          setSystemTheme(actual);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [themeMode]);

  useEffect(() => {
    if (themeMode !== "system" || !window.matchMedia) return;
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (ev: MediaQueryListEvent) => {
      setSystemTheme(ev.matches ? "dark" : "light");
      api.setWindowTheme("system").catch(() => {});
    };
    setSystemTheme(mql.matches ? "dark" : "light");
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [themeMode]);

  return {
    themeMode,
    resolvedTheme,
    setThemeMode,
    themePalette,
    setThemePalette,
  };
}
