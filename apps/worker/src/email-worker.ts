import nodemailer from "nodemailer";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import {
  BRAND_NAME,
  EMAIL_DELIVERY_QUEUE_NAME,
  verifyEmailJobSchema,
  type VerifyEmailJobPayload,
} from "@empulz/shared";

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
  mailpitHost?: string;
  mailpitPort?: number;
  emailFrom?: string;
  transport?: EmailMailTransport;
  logger?: EmailWorkerLogger;
  concurrency?: number;
  autorun?: boolean;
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

export async function processEmailDeliveryJob(
  rawPayload: VerifyEmailJobPayload,
  deps: { transport: EmailMailTransport; emailFrom: string; logger?: EmailWorkerLogger },
): Promise<{ delivered: boolean }> {
  const payload = verifyEmailJobSchema.parse(rawPayload);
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
  return { delivered: false };
}

/**
 * Builds the BullMQ worker that sends verification emails over Mailpit SMTP.
 */
export function createEmailDeliveryWorker(
  options: CreateEmailWorkerOptions,
): Worker<VerifyEmailJobPayload> {
  const host = options.mailpitHost ?? process.env.MAILPIT_HOST ?? "127.0.0.1";
  const port = options.mailpitPort ?? (Number(process.env.MAILPIT_SMTP_PORT) || 1025);
  const emailFrom = options.emailFrom ?? process.env.EMAIL_FROM ?? "noreply@empulz.local";

  const transport: EmailMailTransport =
    options.transport ??
    nodemailer.createTransport({
      host,
      port,
      secure: false,
    });

  const worker = new Worker<VerifyEmailJobPayload>(
    EMAIL_DELIVERY_QUEUE_NAME,
    async (job: Job<VerifyEmailJobPayload>) => {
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

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, type: job?.data?.type, err },
      "Email delivery BullMQ job failed",
    );
  });

  return worker;
}
