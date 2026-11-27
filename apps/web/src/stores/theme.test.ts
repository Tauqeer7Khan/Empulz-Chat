import { describe, it, expect, beforeEach, vi } from "vitest";
import { useThemeStore, getStoredTheme, getEffectiveTheme, applyThemeClass } from "./theme";

describe("Theme Store & Logic", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    vi.restoreAllMocks();
  });

  it("defaults to 'system' when localStorage is empty", () => {
    expect(getStoredTheme()).toBe("system");
  });

  it("reads stored theme from localStorage if valid", () => {
    localStorage.setItem("theme", "dark");
    expect(getStoredTheme()).toBe("dark");

    localStorage.setItem("theme", "light");
    expect(getStoredTheme()).toBe("light");
  });

  it("resolves effective theme based on prefers-color-scheme when system is set", () => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query.includes("dark"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(getEffectiveTheme("system")).toBe("dark");
    expect(getEffectiveTheme("light")).toBe("light");
    expect(getEffectiveTheme("dark")).toBe("dark");
  });

  it("applies and removes 'dark' class on document.documentElement", () => {
    applyThemeClass("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    applyThemeClass("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("useThemeStore updates theme, writes to localStorage, and updates DOM", () => {
    const { setTheme } = useThemeStore.getState();

    setTheme("dark");
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    setTheme("light");
    expect(useThemeStore.getState().theme).toBe("light");
    expect(localStorage.getItem("theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
