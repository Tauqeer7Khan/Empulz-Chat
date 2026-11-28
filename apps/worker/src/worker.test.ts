import { describe, it, expect } from "vitest";
import { Worker } from "bullmq";
import { GITHUB_UNFURL_QUEUE_NAME } from "@empulz/shared";
import { createGitHubUnfurlWorker } from "./worker.js";

describe("@empulz/worker", () => {
  it("constructs a BullMQ Worker bound to the github-unfurl queue without opening network connections when autorun is false", async () => {
    const fakeConnection = {
      status: "wait",
      options: { maxRetriesPerRequest: null },
      on: () => fakeConnection,
      once: () => fakeConnection,
      removeListener: () => fakeConnection,
      disconnect: () => undefined,
      quit: async () => "OK",
    };

    const worker = createGitHubUnfurlWorker({
      db: {} as never,
      valkey: { publish: async () => 1 },
      connection: fakeConnection as never,
      concurrency: 3,
      autorun: false,
    });

    expect(worker).toBeInstanceOf(Worker);
    expect(worker.name).toBe(GITHUB_UNFURL_QUEUE_NAME);
    expect(worker.opts.concurrency).toBe(3);

    await worker.close(true);
  });
});
