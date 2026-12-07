import React, { useEffect } from "react";
import { BRAND_NAME } from "@empulz/shared";
import { LegalLayout, type LegalTocItem } from "../components/legal-layout";
import { CONTACT_EMAIL, OWNER_NAME, SITE_URL } from "../constants/legal";

const PRIVACY_SECTIONS: LegalTocItem[] = [
  { id: "information-we-collect", label: "1. Information We Collect" },
  { id: "how-we-use-your-information", label: "2. How We Use Your Information" },
  { id: "legal-bases", label: "3. Legal Bases" },
  { id: "messages-not-e2ee", label: "4. Messages Are Not End-to-End Encrypted" },
  { id: "cookies-and-local-storage", label: "5. Cookies and Local Storage" },
  { id: "service-providers-and-third-parties", label: "6. Service Providers and Third Parties" },
  { id: "data-retention", label: "7. Data Retention" },
  { id: "security", label: "8. Security" },
  { id: "your-rights", label: "9. Your Rights" },
  { id: "international-transfers", label: "10. International Transfers" },
  { id: "children", label: "11. Children" },
  { id: "workspace-administrators", label: "12. Workspace Administrators" },
  { id: "changes-to-this-policy", label: "13. Changes to This Policy" },
  { id: "contact", label: "14. Contact" },
];

function ContactEmailLink() {
  return (
    <a
      href={`mailto:${CONTACT_EMAIL}`}
      className="text-[var(--accent-primary)] underline underline-offset-4 hover:opacity-80"
    >
      {CONTACT_EMAIL}
    </a>
  );
}

export function PrivacyView() {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = `Privacy Policy | ${BRAND_NAME}`;
    return () => {
      document.title = prevTitle;
    };
  }, []);

  return (
    <LegalLayout
      title="Privacy Policy"
      sections={PRIVACY_SECTIONS}
      intro={
        <>
          This Privacy Policy explains how Empulz Chat (&ldquo;we&rdquo;, &ldquo;us&rdquo;,
          &ldquo;our&rdquo;), operated by {OWNER_NAME}, collects, uses, shares and protects your
          personal data when you use{" "}
          <a
            href={SITE_URL}
            className="text-[var(--accent-primary)] underline underline-offset-4 hover:opacity-80"
          >
            {SITE_URL}
          </a>{" "}
          (the &ldquo;Service&rdquo;).
        </>
      }
    >
      <section aria-labelledby="information-we-collect">
        <h2 id="information-we-collect">1. Information We Collect</h2>
        <p>
          Account information: email address, display name, avatar, hashed password (Argon2; we
          never store your plain password), email verification status, and two-factor (TOTP) and
          passkey (WebAuthn) settings, including hashed recovery codes.
        </p>
        <p>
          Workspace profile information: role, guest status and expiry, custom status text and
          emoji, do-not-disturb settings, and moderation timeout information.
        </p>
        <p>
          Content you create: messages (including thread replies, edit history, reactions, mentions,
          pins), polls, scheduled messages, channel canvases, slash-command and Block Kit content,
          files, images, GIFs, and data imported from other platforms.
        </p>
        <p>
          Technical and security data: IP address and browser/device user agent stored with your
          sessions and in security audit logs, session identifiers, and basic diagnostic and error
          data.
        </p>
        <p>
          Integration data: if you connect GitHub or Google (Calendar/Drive), we store connection
          details and related data (such as calendar events and link previews). Access tokens and
          secrets are encrypted at rest with AES-256-GCM.
        </p>
        <p>
          Notifications data: if you enable web push, we store the subscription details needed to
          send notifications.
        </p>
        <p>
          Usage analytics: aggregated workspace activity statistics generated within our own
          systems. We do not use third-party advertising or analytics trackers.
        </p>
      </section>

      <section aria-labelledby="how-we-use-your-information">
        <h2 id="how-we-use-your-information">2. How We Use Your Information</h2>
        <ul>
          <li>
            Provide, operate and maintain the Service (authentication, messaging, file sharing,
            notifications, integrations).
          </li>
          <li>
            Keep the Service secure: prevent fraud, spam and abuse, detect malware in uploads, and
            investigate incidents.
          </li>
          <li>Enable moderation and reporting.</li>
          <li>
            Send transactional emails (verification, password reset, security alerts,
            notifications).
          </li>
          <li>Provide optional AI summaries and search synthesis.</li>
          <li>Understand aggregate usage and improve the Service.</li>
          <li>Comply with legal obligations.</li>
        </ul>
      </section>

      <section aria-labelledby="legal-bases">
        <h2 id="legal-bases">3. Legal Bases (where applicable, e.g., EEA/UK)</h2>
        <p>
          We process data to perform our contract with you, for our legitimate interests (security,
          abuse prevention, improving the Service), with your consent (e.g., optional integrations
          and push notifications), and to comply with the law.
        </p>
      </section>

      <section aria-labelledby="messages-not-e2ee">
        <h2 id="messages-not-e2ee">4. Messages Are Not End-to-End Encrypted</h2>
        <p>
          Chat messages are encrypted in transit (HTTPS/TLS) but stored on our servers in a form we
          and our infrastructure providers can technically access. They are not end-to-end
          encrypted. Workspace administrators may have access to workspace content according to
          their permissions and workspace policies.
        </p>
      </section>

      <section aria-labelledby="cookies-and-local-storage">
        <h2 id="cookies-and-local-storage">5. Cookies and Local Storage</h2>
        <ul>
          <li>
            Cookie: &ldquo;refresh_token&rdquo; is an HttpOnly, SameSite=Strict, Secure (in
            production) cookie used to keep you signed in and refresh your session. It is strictly
            necessary.
          </li>
          <li>
            Browser localStorage: we store only small preferences, such as theme (light/dark), your
            last active workspace, and dismissed onboarding tips or UI states (for example the
            meeting drawer state and muted meeting IDs).
          </li>
          <li>
            Access tokens are kept in memory only and are not written to localStorage or
            sessionStorage.
          </li>
        </ul>
        <p>We do not use advertising cookies or cross-site tracking.</p>
      </section>

      <section aria-labelledby="service-providers-and-third-parties">
        <h2 id="service-providers-and-third-parties">6. Service Providers and Third Parties</h2>
        <p>We share data with providers that help us run the Service, only as needed:</p>
        <ul>
          <li>
            Hosting and infrastructure: Vercel (frontend) and Railway (API and background workers).
          </li>
          <li>
            Database, cache and storage: PostgreSQL (e.g., Supabase), Redis/Valkey (e.g., Upstash),
            and S3-compatible object storage (e.g., AWS S3, Cloudflare R2 or Supabase Storage) for
            files and image thumbnails.
          </li>
          <li>Email delivery: an SMTP email provider to send transactional email.</li>
          <li>Push notifications: standard Web Push services provided by your browser vendor.</li>
          <li>
            AI (optional): OpenAI, which may receive permitted message text to generate channel
            summaries and search answers.
          </li>
          <li>
            GIFs (optional): Giphy or Tenor, accessed through our server-side proxy so your IP
            address is not sent directly to them for search.
          </li>
          <li>Integrations (optional, when you connect them): GitHub and Google.</li>
          <li>
            Security (optional): Cloudflare Turnstile for bot protection and Have I Been Pwned
            (using k-anonymity, so your password is never sent in full) to check for breached
            passwords.
          </li>
          <li>
            Monitoring (optional): Sentry/GlitchTip and OpenTelemetry for error and performance
            monitoring.
          </li>
        </ul>
        <p>We do not sell your personal data and we do not show ads.</p>
        <p>
          We may also disclose information if required by law, to protect rights, safety and
          security, or in connection with a merger, acquisition or sale of assets.
        </p>
      </section>

      <section aria-labelledby="data-retention">
        <h2 id="data-retention">7. Data Retention</h2>
        <ul>
          <li>
            Messages are kept until deleted by you or per workspace settings. Deleted messages are
            soft-deleted and their text is cleared.
          </li>
          <li>
            Ephemeral messages are automatically purged after they expire. One-time-view messages
            are protected as secrets and are excluded from AI features.
          </li>
          <li>
            Sessions and audit logs (including IP address and user agent) are kept for security and
            compliance and for as long as needed for those purposes.
          </li>
          <li>
            When you request account deletion, there is a 30-day grace period during which you can
            cancel. After that your account is purged or anonymized. Content in shared workspaces
            may remain in anonymized form.
          </li>
          <li>Backups may retain data for a limited period before being overwritten.</li>
        </ul>
      </section>

      <section aria-labelledby="security">
        <h2 id="security">8. Security</h2>
        <p>
          We use measures such as Argon2 password hashing, optional two-factor authentication and
          passkeys, encryption in transit, encryption of integration tokens at rest, row-level
          security for workspace data separation, malware scanning of uploads, and EXIF metadata
          stripping on uploaded images. No system is perfectly secure, so please use a strong,
          unique password.
        </p>
      </section>

      <section aria-labelledby="your-rights">
        <h2 id="your-rights">9. Your Rights</h2>
        <p>
          Depending on where you live (including under India&apos;s Digital Personal Data Protection
          Act, 2023, and GDPR/UK GDPR where applicable), you may have the right to access, correct,
          delete or export your personal data, withdraw consent, object to or restrict certain
          processing, and lodge a complaint with a data protection authority. You can edit much of
          your information in the app and request account deletion there. For other requests, email{" "}
          <ContactEmailLink />. We may need to verify your identity first.
        </p>
      </section>

      <section aria-labelledby="international-transfers">
        <h2 id="international-transfers">10. International Transfers</h2>
        <p>
          Our providers may process data in countries other than your own, including India, the
          United States and the EU. Where required, we rely on appropriate safeguards for such
          transfers.
        </p>
      </section>

      <section aria-labelledby="children">
        <h2 id="children">11. Children</h2>
        <p>
          The Service is not intended for anyone under 16. We do not knowingly collect personal data
          from children under 16. If you believe a child has provided us data, contact{" "}
          <ContactEmailLink /> and we will delete it.
        </p>
      </section>

      <section aria-labelledby="workspace-administrators">
        <h2 id="workspace-administrators">12. Workspace Administrators</h2>
        <p>
          If you join a workspace created by someone else, that workspace&apos;s administrators
          control its settings and can see content and activity in the workspace according to their
          role. Ask them about their own policies.
        </p>
      </section>

      <section aria-labelledby="changes-to-this-policy">
        <h2 id="changes-to-this-policy">13. Changes to This Policy</h2>
        <p>
          We may update this Policy. We will change the &ldquo;Last updated&rdquo; date and, for
          material changes, notify you in the app or by email.
        </p>
      </section>

      <section aria-labelledby="contact">
        <h2 id="contact">14. Contact</h2>
        <p>
          Questions or requests: <ContactEmailLink />
        </p>
        <p>{OWNER_NAME}</p>
      </section>
    </LegalLayout>
  );
}
