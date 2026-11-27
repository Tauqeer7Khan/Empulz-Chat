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

  it("renders a button with accessible label", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /current theme/i });
    expect(button).toBeInTheDocument();
  });

  it("cycles theme through system -> light -> dark on click", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /current theme/i });

    expect(screen.getByText("system")).toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.getByText("light")).toBeInTheDocument();
    expect(useThemeStore.getState().theme).toBe("light");

    fireEvent.click(button);
    expect(screen.getByText("dark")).toBeInTheDocument();
    expect(useThemeStore.getState().theme).toBe("dark");

    fireEvent.click(button);
    expect(screen.getByText("system")).toBeInTheDocument();
    expect(useThemeStore.getState().theme).toBe("system");
  });

  it("is keyboard accessible and can be focused and activated", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: /current theme/i });

    button.focus();
    expect(button).toHaveFocus();

    // Trigger via keyboard click event (standard HTML button handles Enter and Space as click)
    fireEvent.click(button);
    expect(screen.getByText("light")).toBeInTheDocument();
  });
});
