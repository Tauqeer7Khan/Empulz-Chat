import React, { useEffect } from "react";
import { Link } from "react-router";
import { BRAND_NAME } from "@empulz/shared";
import { LegalLayout, type LegalTocItem } from "../components/legal-layout";
import { CONTACT_EMAIL, OWNER_NAME, SITE_URL } from "../constants/legal";

const TERMS_SECTIONS: LegalTocItem[] = [
  { id: "eligibility", label: "1. Eligibility" },
  { id: "your-account", label: "2. Your Account" },
  { id: "workspaces-and-administrators", label: "3. Workspaces and Administrators" },
  { id: "your-content", label: "4. Your Content" },
  { id: "acceptable-use", label: "5. Acceptable Use" },
  { id: "moderation-and-enforcement", label: "6. Moderation and Enforcement" },
  {
    id: "imports-integrations-third-party",
    label: "7. Imports, Integrations and Third-Party Services",
  },
  { id: "ai-features", label: "8. AI Features" },
  { id: "ephemeral-one-time-messages", label: "9. Ephemeral and One-Time Messages" },
  { id: "privacy", label: "10. Privacy" },
  { id: "account-deletion-and-termination", label: "11. Account Deletion and Termination" },
  { id: "intellectual-property", label: "12. Intellectual Property" },
  { id: "availability-and-changes", label: "13. Availability and Changes" },
  { id: "disclaimer-of-warranties", label: "14. Disclaimer of Warranties" },
  { id: "limitation-of-liability", label: "15. Limitation of Liability" },
  { id: "indemnity", label: "16. Indemnity" },
  { id: "changes-to-these-terms", label: "17. Changes to These Terms" },
  { id: "governing-law", label: "18. Governing Law" },
  { id: "contact", label: "19. Contact" },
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

export function TermsView() {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = `Terms and Conditions | ${BRAND_NAME}`;
    return () => {
      document.title = prevTitle;
    };
  }, []);

  return (
    <LegalLayout
      title="Terms and Conditions"
      sections={TERMS_SECTIONS}
      intro={
        <>
          Welcome to Empulz Chat (&ldquo;Empulz Chat&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;,
          &ldquo;our&rdquo;), a team communication and collaboration platform operated by{" "}
          {OWNER_NAME}. By creating an account or using Empulz Chat at{" "}
          <a
            href={SITE_URL}
            className="text-[var(--accent-primary)] underline underline-offset-4 hover:opacity-80"
          >
            {SITE_URL}
          </a>{" "}
          (the &ldquo;Service&rdquo;), you agree to these Terms. If you do not agree, do not use the
          Service.
        </>
      }
    >
      <section aria-labelledby="eligibility">
        <h2 id="eligibility">1. Eligibility</h2>
        <p>
          You must be at least 16 years old to use the Service. If you use Empulz Chat on behalf of
          an organization or workspace, you confirm you have authority to bind it to these Terms.
        </p>
      </section>

      <section aria-labelledby="your-account">
        <h2 id="your-account">2. Your Account</h2>
        <ul>
          <li>
            You must provide accurate information and keep your login details, passkeys, two-factor
            authentication methods and recovery codes secure.
          </li>
          <li>
            You are responsible for all activity under your account. Tell us immediately at{" "}
            <ContactEmailLink /> if you suspect unauthorized access.
          </li>
          <li>
            We may block disposable email addresses and may require verification to prevent abuse.
          </li>
        </ul>
      </section>

      <section aria-labelledby="workspaces-and-administrators">
        <h2 id="workspaces-and-administrators">3. Workspaces and Administrators</h2>
        <p>
          Empulz Chat is organized into workspaces. Workspace owners and administrators may manage
          members, roles, channels, integrations, imports, and moderation (including timeouts,
          removal of members, and handling reports). Content you post in a workspace may be visible
          to other members according to channel permissions (public channels, private channels,
          direct messages, group messages and threads).
        </p>
      </section>

      <section aria-labelledby="your-content">
        <h2 id="your-content">4. Your Content</h2>
        <ul>
          <li>
            You keep ownership of the messages, files, images, GIFs, polls, canvases and other
            content you submit (&ldquo;Your Content&rdquo;).
          </li>
          <li>
            You grant us a limited, non-exclusive, worldwide license to host, store, process,
            transmit and display Your Content solely to operate, secure and improve the Service for
            you and your workspace.
          </li>
          <li>You are responsible for Your Content and confirm you have the rights to share it.</li>
        </ul>
      </section>

      <section aria-labelledby="acceptable-use">
        <h2 id="acceptable-use">5. Acceptable Use</h2>
        <p>You agree not to:</p>
        <ul>
          <li>Break any applicable law or infringe anyone&apos;s rights.</li>
          <li>
            Post or share illegal content, malware, or files that attempt to harm systems (infected
            uploads are quarantined and blocked).
          </li>
          <li>Harass, threaten, abuse, impersonate, or spam others.</li>
          <li>
            Share sexual content involving minors or any content that exploits or endangers
            children.
          </li>
          <li>
            Attempt to access accounts, data or systems without permission, probe or disrupt the
            Service, bypass rate limits or security controls, or scrape the Service.
          </li>
          <li>
            Use the Service to send unsolicited bulk messages or run abusive bots, webhooks or
            integrations.
          </li>
        </ul>
      </section>

      <section aria-labelledby="moderation-and-enforcement">
        <h2 id="moderation-and-enforcement">6. Moderation and Enforcement</h2>
        <p>
          Users can report messages. Workspace moderators and we may review reports, limit or remove
          content, apply slow mode, freeze channels, time out or remove members, and suspend or
          terminate accounts that violate these Terms or put the Service or others at risk.
        </p>
      </section>

      <section aria-labelledby="imports-integrations-third-party">
        <h2 id="imports-integrations-third-party">
          7. Imports, Integrations and Third-Party Services
        </h2>
        <p>
          The Service lets you connect optional third-party services (for example GitHub, Google
          Calendar and Google Drive) and import data from other platforms (for example Slack or
          Pumble). You are responsible for having the right to import such data. Third-party
          services are governed by their own terms and privacy policies, and we are not responsible
          for them.
        </p>
      </section>

      <section aria-labelledby="ai-features">
        <h2 id="ai-features">8. AI Features</h2>
        <p>
          Optional AI features (such as channel summaries and search synthesis) may process
          permitted message content, which may be sent to a third-party AI provider. AI output can
          be inaccurate or incomplete; verify important information before relying on it. These
          features are designed to exclude deleted, ephemeral and one-time-view messages and to
          respect channel permissions.
        </p>
      </section>

      <section aria-labelledby="ephemeral-one-time-messages">
        <h2 id="ephemeral-one-time-messages">9. Ephemeral and One-Time Messages</h2>
        <p>
          Some messages may be set to expire or to be viewed once. We try to honor these settings,
          but we cannot prevent recipients from copying, screenshotting or otherwise saving what
          they can see.
        </p>
      </section>

      <section aria-labelledby="privacy">
        <h2 id="privacy">10. Privacy</h2>
        <p>
          Our{" "}
          <Link
            to="/privacypolicy"
            className="text-[var(--accent-primary)] underline underline-offset-4 hover:opacity-80"
          >
            Privacy Policy
          </Link>{" "}
          (/privacypolicy) explains how we collect and use personal data. It forms part of these
          Terms.
        </p>
      </section>

      <section aria-labelledby="account-deletion-and-termination">
        <h2 id="account-deletion-and-termination">11. Account Deletion and Termination</h2>
        <p>
          You may request deletion of your account. Deletion takes effect after a 30-day grace
          period, after which your account is purged or anonymized. We may suspend or terminate your
          access at any time for violations of these Terms or for security, legal or operational
          reasons. Some content you posted in shared workspaces may remain in anonymized form so
          conversations stay coherent for other members.
        </p>
      </section>

      <section aria-labelledby="intellectual-property">
        <h2 id="intellectual-property">12. Intellectual Property</h2>
        <p>
          The Service, including its software, name, logo and design, belongs to {OWNER_NAME} and
          its licensors, excluding Your Content. You may not copy, modify, reverse engineer or
          resell the Service except as allowed by law.
        </p>
      </section>

      <section aria-labelledby="availability-and-changes">
        <h2 id="availability-and-changes">13. Availability and Changes</h2>
        <p>
          We provide the Service on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis. We
          may modify, suspend or discontinue features at any time and do not guarantee uninterrupted
          or error-free operation. Back up important content.
        </p>
      </section>

      <section aria-labelledby="disclaimer-of-warranties">
        <h2 id="disclaimer-of-warranties">14. Disclaimer of Warranties</h2>
        <p>
          To the fullest extent permitted by law, we disclaim all warranties, express or implied,
          including merchantability, fitness for a particular purpose, and non-infringement.
        </p>
      </section>

      <section aria-labelledby="limitation-of-liability">
        <h2 id="limitation-of-liability">15. Limitation of Liability</h2>
        <p>
          To the fullest extent permitted by law, {OWNER_NAME} will not be liable for any indirect,
          incidental, special, consequential or punitive damages, or for loss of data, profits or
          goodwill arising from your use of the Service. Our total liability for any claim will not
          exceed the amount you paid us for the Service in the 12 months before the claim (which is
          zero if you use the free Service).
        </p>
      </section>

      <section aria-labelledby="indemnity">
        <h2 id="indemnity">16. Indemnity</h2>
        <p>
          You agree to indemnify and hold harmless {OWNER_NAME} from claims, losses and expenses
          (including reasonable legal fees) arising from Your Content, your misuse of the Service,
          or your breach of these Terms.
        </p>
      </section>

      <section aria-labelledby="changes-to-these-terms">
        <h2 id="changes-to-these-terms">17. Changes to These Terms</h2>
        <p>
          We may update these Terms from time to time. We will update the &ldquo;Last updated&rdquo;
          date and, for material changes, may notify you in the app or by email. Continued use after
          changes means you accept them.
        </p>
      </section>

      <section aria-labelledby="governing-law">
        <h2 id="governing-law">18. Governing Law</h2>
        <p>
          These Terms are governed by the laws of India. Courts located in Odisha, India have
          exclusive jurisdiction, subject to any mandatory consumer rights you have under your local
          law.
        </p>
      </section>

      <section aria-labelledby="contact">
        <h2 id="contact">19. Contact</h2>
        <p>
          Questions about these Terms: <ContactEmailLink />
        </p>
      </section>
    </LegalLayout>
  );
}
