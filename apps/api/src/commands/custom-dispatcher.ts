import crypto from "node:crypto";
import { messageBlocksSchema, type MessageBlock } from "@empulz/shared";
import { decryptOAuthToken } from "../crypto/token-crypto.js";

export interface CustomCommandRow {
  id: string;
  command: string;
  webhook_url: string;
  signing_secret: string;
  created_by: string;
}

export interface CustomCommandDispatchResult {
  responseType: "in_channel" | "ephemeral";
  text: string;
  blocks: MessageBlock[] | null;
}

export function signWebhookPayload(secret: string, bodyString: string): string {
  const digest = crypto.createHmac("sha256", secret).update(bodyString).digest("hex");
  return `sha256=${digest}`;
}

export function resolveSigningSecret(
  encryptedOrPlain: string,
  encryptionKey: string | undefined,
  aad: { workspaceId: string; userId: string },
): string {
  if (encryptionKey && encryptedOrPlain.startsWith("v1:")) {
    return decryptOAuthToken(encryptedOrPlain, encryptionKey, {
      workspaceId: aad.workspaceId,
      userId: aad.userId,
      provider: "slash_command",
    });
  }
  return encryptedOrPlain;
}

/**
 * Dispatches a custom slash command webhook HTTP POST with `X-Empulz-Signature` (HMAC-SHA256)
 * and a strict 3-second timeout, returning normalized text and optional validated Block Kit blocks.
 */
export async function dispatchCustomSlashCommand(params: {
  commandRow: CustomCommandRow;
  encryptionKey?: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  userDisplayName: string;
  command: string;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<CustomCommandDispatchResult> {
  const parsedUrl = new URL(params.commandRow.webhook_url);
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error("Invalid slash command webhook protocol");
  }

  const secret = resolveSigningSecret(params.commandRow.signing_secret, params.encryptionKey, {
    workspaceId: params.workspaceId,
    userId: params.commandRow.created_by,
  });

  const payload = {
    workspaceId: params.workspaceId,
    channelId: params.channelId,
    userId: params.userId,
    userDisplayName: params.userDisplayName,
    command: params.command,
    text: params.text,
    timestamp: new Date().toISOString(),
  };
  const bodyString = JSON.stringify(payload);
  const signature = signWebhookPayload(secret, bodyString);

  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(parsedUrl.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Empulz-Signature": signature,
    },
    body: bodyString,
    signal: AbortSignal.timeout(3_000),
  });

  if (!res.ok) {
    throw new Error(`Slash command webhook responded with HTTP ${res.status}`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const json = (await res.json()) as {
      response_type?: string;
      text?: string;
      blocks?: unknown;
    };
    const responseType = json.response_type === "ephemeral" ? "ephemeral" : "in_channel";
    let blocks: MessageBlock[] | null = null;
    if (Array.isArray(json.blocks)) {
      const parsed = messageBlocksSchema.safeParse(json.blocks);
      if (parsed.success) {
        blocks = parsed.data;
      }
    }
    return {
      responseType,
      text: typeof json.text === "string" ? json.text : "",
      blocks,
    };
  }

  const text = await res.text();
  return {
    responseType: "in_channel",
    text: text.trim() || `${params.command} executed`,
    blocks: null,
  };
}
