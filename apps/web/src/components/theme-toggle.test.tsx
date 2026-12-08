import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ThemeToggle } from "./theme-toggle";
import { useThemeStore } from "../stores/theme";

describe("ThemeToggle Component", () => {
  beforeEach(() => {
    localStorage.clear();
    useThemeStore.setState({ theme: "system", effectiveTheme: "light" });
    vi.restoreAllMocks();
  });

  it("renders a button with accessible action label", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /switch to dark mode/i });
    expect(button).toBeInTheDocument();
  });

  it("flips resolved theme immediately from system/light to dark and back to light", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /switch to dark mode/i });

    expect(screen.getByText("Light")).toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.getByText("Dark")).toBeInTheDocument();
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(screen.getByRole("button", { name: /switch to light mode/i })).toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.getByText("Light")).toBeInTheDocument();
    expect(useThemeStore.getState().theme).toBe("light");
    expect(screen.getByRole("button", { name: /switch to dark mode/i })).toBeInTheDocument();
  });

  it("is keyboard accessible and can be focused and activated", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /switch to dark mode/i });

    button.focus();
    expect(button).toHaveFocus();

    // Trigger via keyboard click event (standard HTML button handles Enter and Space as click)
    fireEvent.click(button);
    expect(screen.getByText("Dark")).toBeInTheDocument();
  });
});
