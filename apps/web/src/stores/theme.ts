import { create } from "zustand";

export type Theme = "light" | "dark" | "system";

export interface ThemeState {
  theme: Theme;
  effectiveTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
}

export function getStoredTheme(): Theme {
  if (typeof window === "undefined") return "system";
  try {
    const stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // Ignore localStorage errors
  }
  return "system";
}

export function getEffectiveTheme(theme: Theme): "light" | "dark" {
  if (typeof window === "undefined") return "light";
  if (theme === "system") {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return theme;
}

export function applyThemeClass(effective: "light" | "dark"): void {
  if (typeof document === "undefined") return;
  if (effective === "dark") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}

export const useThemeStore = create<ThemeState>((set, get) => {
  const initialTheme = getStoredTheme();
  const initialEffective = getEffectiveTheme(initialTheme);

  if (typeof window !== "undefined" && window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      if (get().theme === "system") {
        const newEffective = e.matches ? "dark" : "light";
        applyThemeClass(newEffective);
        set({ effectiveTheme: newEffective });
      }
    });
  }

  return {
    theme: initialTheme,
    effectiveTheme: initialEffective,
    setTheme: (theme: Theme) => {
      try {
        localStorage.setItem("theme", theme);
      } catch {
        // ignore
      }
      const effective = getEffectiveTheme(theme);
      applyThemeClass(effective);
      set({ theme, effectiveTheme: effective });
    },
  };
});
