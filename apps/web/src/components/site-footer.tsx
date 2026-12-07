import React from "react";
import { Link } from "react-router";
import { BRAND_NAME } from "@empulz/shared";

interface SiteFooterProps {
  className?: string;
}

export function SiteFooter({ className = "" }: SiteFooterProps) {
  const year = new Date().getFullYear();

  return (
    <footer
      className={`w-full border-t border-[var(--border-hairline)] py-4 px-4 text-xs text-[var(--text-muted)] ${className}`}
    >
      <div className="max-w-3xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
        <span>
          &copy; {year} {BRAND_NAME}
        </span>
        <nav aria-label="Legal navigation" className="flex items-center gap-4">
          <Link
            to="/termsofconditions"
            className="hover:text-[var(--text-primary)] underline-offset-4 hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
          >
            Terms and Conditions
          </Link>
          <Link
            to="/privacypolicy"
            className="hover:text-[var(--text-primary)] underline-offset-4 hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded"
          >
            Privacy Policy
          </Link>
        </nav>
      </div>
    </footer>
  );
}
