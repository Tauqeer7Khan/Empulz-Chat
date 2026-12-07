import React from "react";
import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";
import { LEGAL_LAST_UPDATED } from "../constants/legal";
import { SiteFooter } from "./site-footer";
import { ThemeToggle } from "./theme-toggle";

export interface LegalTocItem {
  id: string;
  label: string;
}

interface LegalLayoutProps {
  title: string;
  intro: React.ReactNode;
  sections: LegalTocItem[];
  children: React.ReactNode;
}

export function LegalLayout({ title, intro, sections, children }: LegalLayoutProps) {
  const handleTocClick = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    e.preventDefault();
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      window.history.replaceState(null, "", `#${id}`);
    }
  };

  return (
    <div className="paper-canvas min-h-dvh flex flex-col bg-background text-text scroll-smooth">
      <header className="sticky top-0 z-20 border-b border-[var(--border-hairline)] bg-surface/95 backdrop-blur px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        <Link
          to="/"
          className="flex items-center gap-2 font-bold text-sm tracking-tight text-text hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
        >
          <span className="h-6 w-6 rounded-[var(--radius-row)] bg-primary text-primary-foreground flex items-center justify-center text-xs font-black">
            E
          </span>
          <span>{BRAND_NAME}</span>
        </Link>

        <div className="flex items-center gap-3">
          <ThemeToggle />
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to app</span>
          </Link>
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-8">
        <div className="space-y-3 border-b border-[var(--border-hairline)] pb-6">
          <h1 className="font-display text-3xl sm:text-4xl font-medium tracking-tight text-text">
            {title}
          </h1>
          <p className="text-xs font-medium text-muted">Last updated: {LEGAL_LAST_UPDATED}</p>
          <p className="text-sm sm:text-[15px] leading-7 text-[var(--text-secondary)]">{intro}</p>
        </div>

        <nav
          aria-label="Table of contents"
          className="rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-[var(--shadow-sm)] p-4 sm:p-5"
        >
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">
            Table of Contents
          </h2>
          <ol className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
            {sections.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  onClick={(e) => handleTocClick(e, section.id)}
                  className="text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <article className="space-y-8 text-sm sm:text-[15px] leading-7 text-[var(--text-secondary)] [&_h2]:font-display [&_h2]:text-xl [&_h2]:sm:text-2xl [&_h2]:font-medium [&_h2]:text-text [&_h2]:mb-2.5 [&_h2]:scroll-mt-20 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1.5 [&_ul]:mt-2 [&_p+p]:mt-2">
          {children}
        </article>
      </main>

      <SiteFooter className="relative z-10 bg-surface" />
    </div>
  );
}
