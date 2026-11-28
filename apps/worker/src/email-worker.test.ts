import { describe, it, expect, vi } from "vitest";
import { Worker } from "bullmq";
import { EMAIL_DELIVERY_QUEUE_NAME } from "@empulz/shared";
import {
  createEmailDeliveryWorker,
  processEmailDeliveryJob,
  renderPasswordResetEmail,
  renderVerificationEmail,
  renderWorkspaceInviteEmail,
} from "./email-worker.js";

describe("Mailpit Email Delivery Worker", () => {
  it("renders HTML-escaped multipart verification emails with 24h expiry notice", () => {
    const rendered = renderVerificationEmail({
      displayName: "Alice <Admin>",
      verificationUrl: "http://localhost:5173/verify-email?token=abc123",
    });

    expect(rendered.subject).toContain("Empulz Chat");
    expect(rendered.text).toContain("Alice <Admin>");
    expect(rendered.text).toContain("http://localhost:5173/verify-email?token=abc123");
    expect(rendered.text).toContain("24 hours");
    expect(rendered.html).toContain("Alice &lt;Admin&gt;");
    expect(rendered.html).toContain("http://localhost:5173/verify-email?token=abc123");
  });

  it("delivers verify_email jobs via configured transport and binds worker to email_delivery queue", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "msg-1" });
    const res = await processEmailDeliveryJob(
      {
        type: "verify_email",
        email: "newuser@example.com",
        displayName: "New User",
        token: "a".repeat(64),
        verificationUrl: `http://localhost:5173/verify-email?token=${"a".repeat(64)}`,
      },
      {
        transport: { sendMail },
        emailFrom: "noreply@empulz.local",
      },
    );

    expect(res).toEqual({ delivered: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({
      from: "noreply@empulz.local",
      to: "newuser@example.com",
    });

    const fakeConnection = {
      status: "wait",
      options: { maxRetriesPerRequest: null },
      on: () => fakeConnection,
      once: () => fakeConnection,
      removeListener: () => fakeConnection,
      disconnect: () => undefined,
      quit: async () => "OK",
    };

    const worker = createEmailDeliveryWorker({
      connection: fakeConnection as never,
      transport: { sendMail },
      autorun: false,
    });

    expect(worker).toBeInstanceOf(Worker);
    expect(worker.name).toBe(EMAIL_DELIVERY_QUEUE_NAME);
    await worker.close(true);
  });

  it("renders and delivers reset_password emails with 1-hour expiry and ignore disclaimer", async () => {
    const rendered = renderPasswordResetEmail({
      displayName: "Bob <Owner>",
      resetUrl: "http://localhost:5173/reset-password?token=reset123",
    });

    expect(rendered.subject).toContain("Reset your Empulz Chat password");
    expect(rendered.text).toContain("1 hour");
    expect(rendered.text).toContain(
      "If you did not request this password reset, please ignore this email or contact support.",
    );
    expect(rendered.html).toContain("Bob &lt;Owner&gt;");
    expect(rendered.html).toContain("http://localhost:5173/reset-password?token=reset123");

    const sendMail = vi.fn().mockResolvedValue({ messageId: "msg-reset-1" });
    const res = await processEmailDeliveryJob(
      {
        type: "reset_password",
        email: "bob@example.com",
        displayName: "Bob",
        token: "r".repeat(64),
        resetUrl: `http://localhost:5173/reset-password?token=${"r".repeat(64)}`,
      },
      {
        transport: { sendMail },
        emailFrom: "noreply@empulz.local",
      },
    );

    expect(res).toEqual({ delivered: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({
      from: "noreply@empulz.local",
      to: "bob@example.com",
      subject: "Reset your Empulz Chat password",
    });
  });

  it("renders and delivers workspace_invite emails with HTML escaping and 7-day expiry notice", async () => {
    const rendered = renderWorkspaceInviteEmail({
      workspaceName: "Acme <Labs>",
      inviterName: "Alice & Co",
      role: "admin",
      inviteUrl: "http://localhost:5173/invite/tok999",
    });

    expect(rendered.subject).toContain("Alice & Co invited you to join Acme <Labs>");
    expect(rendered.text).toContain("7 days");
    expect(rendered.html).toContain("Acme &lt;Labs&gt;");
    expect(rendered.html).toContain("Alice &amp; Co");
    expect(rendered.html).toContain("Accept Invitation");
    expect(rendered.html).toContain("http://localhost:5173/invite/tok999");

    const sendMail = vi.fn().mockResolvedValue({ messageId: "msg-invite-1" });
    const res = await processEmailDeliveryJob(
      {
        type: "workspace_invite",
        email: "invitee@example.com",
        workspaceName: "Acme Labs",
        inviterName: "Alice",
        role: "admin",
        token: "w".repeat(64),
        inviteUrl: `http://localhost:5173/invite/${"w".repeat(64)}`,
      },
      {
        transport: { sendMail },
        emailFrom: "noreply@empulz.local",
      },
    );

    expect(res).toEqual({ delivered: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({
      from: "noreply@empulz.local",
      to: "invitee@example.com",
    });
  });
});
