import nodemailer from "nodemailer";
import { UnrecoverableError, Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import {
  BRAND_NAME,
  EMAIL_DELIVERY_QUEUE_NAME,
  emailDeliveryJobSchema,
  type EmailDeliveryJobPayload,
} from "@empulz/shared";
import { attachWorkerHandlers } from "./bullmq.js";

export interface EmailWorkerLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

export interface EmailMailTransport {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
  close?: () => void;
}

export interface CreateEmailWorkerOptions {
  connection: Redis;
  emailProvider?: "smtp" | "resend";
  resendApiKey?: string;
  fetchImpl?: typeof fetch;
  mailpitHost?: string;
  mailpitPort?: number;
  emailFrom?: string;
  transport?: EmailMailTransport;
  logger?: EmailWorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

export function createResendEmailTransport(options: {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): EmailMailTransport {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  return {
    async sendMail({ from, to, subject, text, html }) {
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.ok) {
        return res.json().catch(() => ({}));
      }

      let errCode = "unknown";
      try {
        const body = (await res.json()) as { name?: unknown };
        if (typeof body?.name === "string" && body.name.length > 0) {
          errCode = body.name;
        }
      } catch {
        // Ignore unreadable error body
      }

      if (res.status === 429 || res.status >= 500) {
        throw new Error(`Resend API transient error (status=${res.status}, code=${errCode})`);
      }

      throw new UnrecoverableError(
        `Resend API rejected email (status=${res.status}, code=${errCode})`,
      );
    },
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderVerificationEmail(params: {
  displayName: string;
  verificationUrl: string;
  brandName?: string;
}): { subject: string; text: string; html: string } {
  const brand = params.brandName ?? BRAND_NAME;
  const subject = `Verify your ${brand} email address`;
  const text = [
    `Hi ${params.displayName},`,
    "",
    `Welcome to ${brand}! Verify your email address by visiting the link below:`,
    params.verificationUrl,
    "",
    "This verification link expires in 24 hours.",
    "If you did not create an account, you can safely ignore this email.",
  ].join("\n");

  const safeBrand = escapeHtml(brand);
  const safeName = escapeHtml(params.displayName);
  const safeUrl = escapeHtml(params.verificationUrl);

  const html = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; background: #f9fafb; padding: 24px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px;">
      <h1 style="margin: 0 0 12px; font-size: 20px; color: #111827;">${safeBrand}</h1>
      <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.5;">Hi ${safeName},</p>
      <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.5;">
        Confirm your email address by clicking the button below:
      </p>
      <p style="margin: 0 0 20px;">
        <a href="${safeUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 10px 18px; border-radius: 8px;">
          Verify Email Address
        </a>
      </p>
      <p style="margin: 0 0 12px; font-size: 12px; color: #6b7280; word-break: break-all;">
        Or paste this link into your browser: ${safeUrl}
      </p>
      <p style="margin: 0; font-size: 12px; color: #6b7280;">
        This link expires in 24 hours.
      </p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

export function renderPasswordResetEmail(params: {
  displayName: string;
  resetUrl: string;
  brandName?: string;
}): { subject: string; text: string; html: string } {
  const brand = params.brandName ?? BRAND_NAME;
  const subject = `Reset your ${brand} password`;
  const text = [
    `Hi ${params.displayName},`,
    "",
    `We received a request to reset your ${brand} password. Choose a new password using the link below:`,
    params.resetUrl,
    "",
    "This reset token expires in 1 hour.",
    "If you did not request this password reset, please ignore this email or contact support.",
  ].join("\n");

  const safeBrand = escapeHtml(brand);
  const safeName = escapeHtml(params.displayName);
  const safeUrl = escapeHtml(params.resetUrl);

  const html = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; background: #f9fafb; padding: 24px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px;">
      <h1 style="margin: 0 0 12px; font-size: 20px; color: #111827;">${safeBrand}</h1>
      <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.5;">Hi ${safeName},</p>
      <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.5;">
        We received a request to reset your password. Click the button below to choose a new password:
      </p>
      <p style="margin: 0 0 20px;">
        <a href="${safeUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 10px 18px; border-radius: 8px;">
          Reset Password
        </a>
      </p>
      <p style="margin: 0 0 12px; font-size: 12px; color: #6b7280; word-break: break-all;">
        Or paste this link into your browser: ${safeUrl}
      </p>
      <p style="margin: 0 0 8px; font-size: 12px; color: #6b7280;">
        This reset token expires in 1 hour.
      </p>
      <p style="margin: 0; font-size: 12px; color: #6b7280;">
        If you did not request this password reset, please ignore this email or contact support.
      </p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

export function renderWorkspaceInviteEmail(params: {
  workspaceName: string;
  inviterName: string;
  role: string;
  inviteUrl: string;
  brandName?: string;
}): { subject: string; text: string; html: string } {
  const brand = params.brandName ?? BRAND_NAME;
  const subject = `${params.inviterName} invited you to join ${params.workspaceName} on ${brand}`;
  const text = [
    `Hi,`,
    "",
    `${params.inviterName} has invited you to join the "${params.workspaceName}" workspace on ${brand} as ${params.role}.`,
    "",
    "Accept Invitation:",
    params.inviteUrl,
    "",
    "This invitation expires in 7 days.",
    "If you were not expecting this invitation, you can safely ignore this email.",
  ].join("\n");

  const safeBrand = escapeHtml(brand);
  const safeWorkspace = escapeHtml(params.workspaceName);
  const safeInviter = escapeHtml(params.inviterName);
  const safeRole = escapeHtml(params.role);
  const safeUrl = escapeHtml(params.inviteUrl);

  const html = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; background: #f9fafb; padding: 24px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px;">
      <h1 style="margin: 0 0 12px; font-size: 20px; color: #111827;">${safeBrand}</h1>
      <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.5;">
        <strong>${safeInviter}</strong> has invited you to join <strong>${safeWorkspace}</strong> as <strong>${safeRole}</strong>.
      </p>
      <p style="margin: 0 0 20px;">
        <a href="${safeUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 10px 18px; border-radius: 8px;">
          Accept Invitation
        </a>
      </p>
      <p style="margin: 0 0 12px; font-size: 12px; color: #6b7280; word-break: break-all;">
        Or paste this link into your browser: ${safeUrl}
      </p>
      <p style="margin: 0 0 8px; font-size: 12px; color: #6b7280;">
        This invitation expires in 7 days.
      </p>
      <p style="margin: 0; font-size: 12px; color: #6b7280;">
        If you were not expecting this invitation, you can safely ignore this email.
      </p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

export async function processEmailDeliveryJob(
  rawPayload: EmailDeliveryJobPayload,
  deps: { transport: EmailMailTransport; emailFrom: string; logger?: EmailWorkerLogger },
): Promise<{ delivered: boolean }> {
  const payload = emailDeliveryJobSchema.parse(rawPayload);
  if (payload.type === "verify_email") {
    const emailContent = renderVerificationEmail({
      displayName: payload.displayName,
      verificationUrl: payload.verificationUrl,
    });
    await deps.transport.sendMail({
      from: deps.emailFrom,
      to: payload.email,
      subject: emailContent.subject,
      text: emailContent.text,
      html: emailContent.html,
    });
    deps.logger?.info?.({ type: payload.type }, "Processed verification email job");
    return { delivered: true };
  }

  if (payload.type === "reset_password") {
    const emailContent = renderPasswordResetEmail({
      displayName: payload.displayName,
      resetUrl: payload.resetUrl,
    });
    await deps.transport.sendMail({
      from: deps.emailFrom,
      to: payload.email,
      subject: emailContent.subject,
      text: emailContent.text,
      html: emailContent.html,
    });
    deps.logger?.info?.({ type: payload.type }, "Processed password reset email job");
    return { delivered: true };
  }

  if (payload.type === "workspace_invite") {
    const emailContent = renderWorkspaceInviteEmail({
      workspaceName: payload.workspaceName,
      inviterName: payload.inviterName,
      role: payload.role,
      inviteUrl: payload.inviteUrl,
    });
    await deps.transport.sendMail({
      from: deps.emailFrom,
      to: payload.email,
      subject: emailContent.subject,
      text: emailContent.text,
      html: emailContent.html,
    });
    deps.logger?.info?.({ type: payload.type }, "Processed workspace invite email job");
    return { delivered: true };
  }

  return { delivered: false };
}

/**
 * Builds the BullMQ worker that sends verification, password-reset, and invite emails
 * via configured transport (`smtp` or `resend`).
 */
export function createEmailDeliveryWorker(
  options: CreateEmailWorkerOptions,
): Worker<EmailDeliveryJobPayload> {
  const provider = options.emailProvider ?? (process.env.EMAIL_PROVIDER as "smtp" | "resend" | undefined) ?? "smtp";
  const host = options.mailpitHost ?? process.env.MAILPIT_HOST ?? "127.0.0.1";
  const port = options.mailpitPort ?? (Number(process.env.MAILPIT_SMTP_PORT) || 1025);
  const emailFrom = options.emailFrom ?? process.env.EMAIL_FROM ?? "noreply@empulz.local";

  let transport: EmailMailTransport;
  if (options.transport) {
    transport = options.transport;
  } else if (provider === "resend") {
    const apiKey = options.resendApiKey ?? process.env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error("RESEND_API_KEY is required when EMAIL_PROVIDER=resend");
    }
    transport = createResendEmailTransport({
      apiKey,
      fetchImpl: options.fetchImpl,
    });
  } else {
    transport = nodemailer.createTransport({
      host,
      port,
      secure: false,
    });
  }

  const worker = new Worker<EmailDeliveryJobPayload>(
    EMAIL_DELIVERY_QUEUE_NAME,
    async (job: Job<EmailDeliveryJobPayload>) => {
      return processEmailDeliveryJob(job.data, {
        transport,
        emailFrom,
        logger: options.logger,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, EMAIL_DELIVERY_QUEUE_NAME, options.logger);

  return worker;
}
