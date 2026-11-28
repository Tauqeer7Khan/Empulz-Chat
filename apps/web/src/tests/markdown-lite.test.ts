import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { parseMarkdownLite, toSafeHttpUrl } from "../lib/markdown-lite";
import { FormattedBody } from "../components/messages/formatted-body";

describe("markdown-lite AST parser and renderer", () => {
  it("parses paragraphs, bold, italic, strike, inline code, fenced code blocks, blockquotes, mentions, and safe http/https links", () => {
    const sample = [
      "> Quoted **bold** and *italic* and ~~gone~~ with `const x = 1`",
      "",
      "Hey @Alice Tester and @Bob, check https://example.com/docs?a=1 and [site](http://localhost:5173/test).",
      "",
      "```ts",
      "const safe = true;",
      "```",
    ].join("\n");

    const ast = parseMarkdownLite(sample, {
      mentionTargets: [
        { userId: "u-1", displayName: "Alice Tester" },
        { userId: "u-2", displayName: "Bob" },
      ],
    });

    expect(ast[0]?.type).toBe("blockquote");
    expect(ast[1]?.type).toBe("paragraph");
    expect(ast[2]).toEqual({
      type: "code_block",
      language: "ts",
      code: "const safe = true;",
    });

    const { container } = render(
      React.createElement(FormattedBody, {
        body: sample,
        currentUserId: "u-1",
        mentionTargets: [
          { userId: "u-1", displayName: "Alice Tester" },
          { userId: "u-2", displayName: "Bob" },
        ],
      }),
    );

    expect(container.querySelector("blockquote")).toBeInTheDocument();
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("em")?.textContent).toBe("italic");
    expect(container.querySelector("del")?.textContent).toBe("gone");
    expect(screen.getByText("const x = 1").tagName).toBe("CODE");
    expect(container.querySelector("pre code")?.textContent).toBe("const safe = true;");

    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "https://example.com/docs?a=1");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[1]).toHaveAttribute("href", "http://localhost:5173/test");

    // Current-user mention highlighted distinctly from other mention
    const myMention = screen.getByText("@Alice Tester");
    const bobMention = screen.getByText("@Bob");
    expect(myMention.className).toContain("bg-primary/20");
    expect(bobMention.className).not.toContain("bg-primary/20");
  });

  it("rejects javascript:, data:, vbscript:, and relative URLs, rendering them strictly as plain text", () => {
    expect(toSafeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(toSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(toSafeHttpUrl("vbscript:msgbox(1)")).toBeNull();
    expect(toSafeHttpUrl("/relative/path")).toBeNull();

    const hostile =
      "Try javascript:alert(1) or data:text/html,<script>1</script> or [click](javascript:evil()) or [d](data:text/plain,hi) or [v](vbscript:run)";

    const { container } = render(React.createElement(FormattedBody, { body: hostile }));

    // ZERO <a> elements produced for unsafe schemes
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.textContent).toContain("javascript:alert(1)");
    expect(container.textContent).toContain("data:text/html");
  });
});
