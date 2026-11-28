import { describe, it, expect, vi } from "vitest";
import { Worker } from "bullmq";
import { EMAIL_DELIVERY_QUEUE_NAME } from "@empulz/shared";
import {
  createEmailDeliveryWorker,
  processEmailDeliveryJob,
  renderVerificationEmail,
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
});
