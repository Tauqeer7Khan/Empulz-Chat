import { describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import {
  buildBullMqRedisOptions,
  buildRedisConnectionOptions,
  isRedisTlsUrl,
} from "@empulz/shared";
import { createBullMqValkeyClient, createValkeyClient } from "../realtime/valkey.js";
import { buildS3ClientConfig, createS3StorageService } from "../storage/s3-storage.js";

describe("Cloud Drivers Compatibility (Supabase S3 & Upstash Redis TLS)", () => {
  describe("Redis / Valkey TLS URL compatibility", () => {
    it("detects rediss:// TLS URLs vs plain redis:// URLs", () => {
      expect(isRedisTlsUrl("redis://localhost:6379")).toBe(false);
      expect(isRedisTlsUrl("rediss://default:token@us1-example.upstash.io:6379")).toBe(true);
      expect(isRedisTlsUrl("  REDISS://default:token@example.upstash.io:6379  ")).toBe(true);
    });

    it("adds tls.rejectUnauthorized=false only for rediss:// connections", () => {
      const plainOpts = buildRedisConnectionOptions("redis://localhost:6379", {
        maxRetriesPerRequest: 3,
      });
      expect(plainOpts.tls).toBeUndefined();
      expect(plainOpts.maxRetriesPerRequest).toBe(3);

      const tlsOpts = buildRedisConnectionOptions(
        "rediss://default:token@us1-example.upstash.io:6379",
        { maxRetriesPerRequest: 3 },
      );
      expect(tlsOpts.tls).toEqual({ rejectUnauthorized: false });
      expect(tlsOpts.maxRetriesPerRequest).toBe(3);
    });

    it("configures BullMQ connection options with maxRetriesPerRequest=null, exponential backoff, and TLS", () => {
      const bullOpts = buildBullMqRedisOptions(
        "rediss://default:token@us1-example.upstash.io:6379",
      );
      expect(bullOpts.maxRetriesPerRequest).toBeNull();
      expect(bullOpts.tls).toEqual({ rejectUnauthorized: false });
      expect(bullOpts.retryStrategy?.(1)).toBe(500);
      expect(bullOpts.retryStrategy?.(4)).toBe(2_000);
      expect(bullOpts.retryStrategy?.(100)).toBe(15_000);
    });

    it("initializes ioredis clients with lazyConnect for redis:// and rediss://", async () => {
      const plainClient = createValkeyClient("redis://localhost:6379", { lazyConnect: true });
      const tlsClient = createBullMqValkeyClient(
        "rediss://default:token@us1-example.upstash.io:6379",
        { lazyConnect: true },
      );

      expect(plainClient.options.tls).toBeUndefined();
      expect(tlsClient.options.tls).toEqual({ rejectUnauthorized: false });
      expect(tlsClient.options.maxRetriesPerRequest).toBe(3);
      expect(tlsClient.options.enableOfflineQueue).toBe(false);

      plainClient.disconnect();
      tlsClient.disconnect();
    });
  });

  describe("Supabase S3 & custom endpoint compatibility", () => {
    it("configures forcePathStyle=true and normalizes trailing slash for Supabase S3 endpoints", async () => {
      const cfg = buildS3ClientConfig({
        endpoint: "https://abcdefghijklmnop.supabase.co/storage/v1/s3/",
        region: "us-east-1",
        bucket: "empulz-attachments",
        accessKeyId: "supabase-access-key",
        secretAccessKey: "supabase-secret-key",
      });

      expect(cfg.endpoint).toBe("https://abcdefghijklmnop.supabase.co/storage/v1/s3");
      expect(cfg.forcePathStyle).toBe(true);
      expect(cfg.region).toBe("us-east-1");

      const client = new S3Client(cfg);
      expect(client.config.forcePathStyle).toBe(true);
      const resolvedEndpoint = await client.config.endpoint?.();
      expect(resolvedEndpoint?.hostname).toBe("abcdefghijklmnop.supabase.co");
      expect(resolvedEndpoint?.path).toBe("/storage/v1/s3");
    });

    it("omits custom endpoint and forcePathStyle when using standard AWS S3", () => {
      const cfg = buildS3ClientConfig({
        region: "us-west-2",
        bucket: "empulz-attachments",
        accessKeyId: "aws-key",
        secretAccessKey: "aws-secret",
      });

      expect("endpoint" in cfg).toBe(false);
      expect("forcePathStyle" in cfg).toBe(false);
      expect(cfg.region).toBe("us-west-2");
    });

    it("supports presigned upload, download URLs, and object writes on Supabase S3 endpoints", async () => {
      const send = vi.fn().mockResolvedValue({});
      const presignFn = vi
        .fn()
        .mockResolvedValueOnce(
          "https://abcdefghijklmnop.supabase.co/storage/v1/s3/empulz-attachments/att-1.png?X-Amz-Signature=upload",
        )
        .mockResolvedValueOnce(
          "https://abcdefghijklmnop.supabase.co/storage/v1/s3/empulz-attachments/att-1.png?X-Amz-Signature=download",
        );

      const storage = createS3StorageService(
        {
          endpoint: "https://abcdefghijklmnop.supabase.co/storage/v1/s3",
          region: "us-east-1",
          bucket: "empulz-attachments",
          accessKeyId: "supabase-access-key",
          secretAccessKey: "supabase-secret-key",
        },
        {
          s3Client: { send } as unknown as S3Client,
          presignFn,
        },
      );

      const upload = await storage.createUploadPresignedUrl({
        attachmentId: "00000000-0000-0000-0000-000000000001",
        workspaceId: "00000000-0000-0000-0000-000000000002",
        uploaderId: "00000000-0000-0000-0000-000000000003",
        storageKey: "att-1.png",
        fileName: "att-1.png",
        mimeType: "image/png",
        fileSize: 2048,
      });
      expect(upload.uploadUrl).toContain("/storage/v1/s3/empulz-attachments/att-1.png");

      const downloadUrl = await storage.createDownloadPresignedUrl("att-1.png");
      expect(downloadUrl).toContain("X-Amz-Signature=download");

      const written = await storage.writeObject?.({
        storageKey: "att-1.png",
        fileName: "att-1.png",
        body: Buffer.from("hello-supabase"),
        mimeType: "image/png",
      });
      expect(written?.bytesWritten).toBe(14);
      expect(send).toHaveBeenCalledTimes(1);
    });
  });
});
