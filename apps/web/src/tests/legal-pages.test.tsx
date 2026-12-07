import React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AppRoutes } from "../routes";
import { useAuthStore } from "../stores/auth";

describe("Public Legal Pages", () => {
  beforeEach(() => {
    useAuthStore.setState({ status: "guest", user: null, accessToken: null });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders Terms and Conditions at /termsofconditions without authentication", () => {
    render(
      <MemoryRouter initialEntries={["/termsofconditions"]}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Terms and Conditions" })).toBeVisible();
    expect(document.title).toBe("Terms and Conditions | Empulz Chat");
    expect(screen.getByRole("navigation", { name: "Table of contents" })).toBeVisible();
    const mailLinks = screen.getAllByRole("link", { name: "{{CONTACT_EMAIL}}" });
    expect(mailLinks.length).toBeGreaterThan(0);
    expect(mailLinks[0]).toHaveAttribute("href", "mailto:{{CONTACT_EMAIL}}");
  });

  it("renders Privacy Policy at /privacypolicy without authentication", () => {
    render(
      <MemoryRouter initialEntries={["/privacypolicy"]}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
    expect(document.title).toBe("Privacy Policy | Empulz Chat");
    expect(screen.getByRole("navigation", { name: "Table of contents" })).toBeVisible();
    const mailLinks = screen.getAllByRole("link", { name: "{{CONTACT_EMAIL}}" });
    expect(mailLinks.length).toBeGreaterThan(0);
    expect(mailLinks[0]).toHaveAttribute("href", "mailto:{{CONTACT_EMAIL}}");
  });
});
