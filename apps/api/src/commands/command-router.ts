import crypto from "node:crypto";
import type { Redis } from "ioredis";
import type { Pool, PoolClient } from "pg";
import { Permissions, hasPermission, hasRole, type MessageBlock } from "@empulz/shared";
import { canAccessChannel, resolveMemberChannelPermissions } from "../authz/index.js";
import { allocateChannelSeq } from "../realtime/channel-events.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { dispatchCustomSlashCommand, type CustomCommandRow } from "./custom-dispatcher.js";

export interface BuiltinCommandSpec {
  command: string;
  description: string;
  usageHint: string | null;
}

export const BUILTIN_COMMANDS: readonly BuiltinCommandSpec[] = [
  { command: "/shrug", description: "Appends ¯\\_(ツ)_/¯ to your message", usageHint: "[message]" },
  {
    command: "/tableflip",
    description: "Appends (╯°□°)╯︵ ┻━┻ to your message",
    usageHint: "[message]",
  },
  { command: "/flip", description: "Flips a coin (Heads or Tails)", usageHint: null },
  { command: "/topic", description: "Updates the current channel topic", usageHint: "[new topic]" },
  {
    command: "/status",
    description: "Updates your custom workspace status",
    usageHint: "[emoji] [status text]",
  },
  {
    command: "/mcp",
    description: "Compiles channel context (topic, canvas, pins, recent messages) into Markdown",
    usageHint: null,
  },
  {
    command: "/help",
    description: "Lists available built-in and custom commands",
    usageHint: null,
  },
];

export interface ExecuteCommandResult {
  responseType: "in_channel" | "ephemeral";
  text: string;
  blocks?: MessageBlock[] | null;
  messageId?: string;
}

export function normalizeCommandName(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

async function postChannelMessage(
  client: PoolClient,
  params: {
    workspaceId: string;
    channelId: string;
    authorId: string;
    body: string;
    kind: "user" | "system";
    blocks?: MessageBlock[] | null;
  },
) {
  const clientMsgId = crypto.randomUUID();
  const seq = await allocateChannelSeq(client, params.channelId);
  const msgRes = await client.query<{
    id: string;
    workspace_id: string;
    channel_id: string;
    author_id: string;
    body: string;
    kind: "user" | "system";
    blocks: MessageBlock[] | null;
    seq: number | string;
    created_at: Date;
  }>(
    `INSERT INTO messages (
       workspace_id, channel_id, author_id, client_msg_id, body, kind, blocks, seq
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     RETURNING id, workspace_id, channel_id, author_id, body, kind, blocks, seq, created_at`,
    [
      params.workspaceId,
      params.channelId,
      params.authorId,
      clientMsgId,
      params.body,
      params.kind,
      params.blocks ? JSON.stringify(params.blocks) : null,
      seq,
    ],
  );
  const row = msgRes.rows[0]!;

  await client.query(
    `UPDATE channels SET last_message_id = $1 WHERE id = $2 AND workspace_id = $3`,
    [row.id, params.channelId, params.workspaceId],
  );

  const userRes = await client.query<{ display_name: string; avatar_url: string | null }>(
    `SELECT display_name, avatar_url FROM users WHERE id = $1`,
    [params.authorId],
  );
  const author = userRes.rows[0];

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelId: row.channel_id,
    authorId: row.author_id,
    authorDisplayName: author?.display_name ?? "Member",
    authorAvatarUrl: author?.avatar_url ?? null,
    body: row.body,
    kind: row.kind,
    blocks: row.blocks ?? null,
    seq: Number(row.seq),
    mentions: [],
    reactions: [],
    attachments: [],
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Executes a built-in or workspace-registered custom slash command in a channel.
 */
export async function executeSlashCommand(params: {
  pool: Pool;
  valkey: Redis;
  encryptionKey?: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  workspaceRole: "owner" | "admin" | "member";
  userDisplayName: string;
  command: string;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; result: ExecuteCommandResult }
  | { ok: false; status: number; code: string; message: string }
> {
  const cmd = normalizeCommandName(params.command);
  const trimmedText = params.text.trim();

  // First check channel access & built-in vs custom command
  const prep = await withTenantContext(
    params.pool,
    { workspaceId: params.workspaceId, userId: params.userId },
    async (_tx, client) => {
      const access = await canAccessChannel(
        client,
        { userId: params.userId, workspaceRole: params.workspaceRole },
        params.channelId,
        "post",
      );
      if (!access.allowed) {
        return { errorStatus: 403, errorCode: "FORBIDDEN", errorMessage: "Cannot access channel" };
      }

      if (cmd === "/shrug" || cmd === "/tableflip" || cmd === "/flip") {
        const suffix =
          cmd === "/shrug"
            ? "¯\\_(ツ)_/¯"
            : cmd === "/tableflip"
              ? "(╯°□°)╯︵ ┻━┻"
              : `🪙 ${crypto.randomInt(0, 2) === 0 ? "Heads" : "Tails"}!`;
        const body = trimmedText ? `${trimmedText} ${suffix}` : suffix;
        const posted = await postChannelMessage(client, {
          workspaceId: params.workspaceId,
          channelId: params.channelId,
          authorId: params.userId,
          body,
          kind: "user",
        });
        return { posted, responseType: "in_channel" as const, text: body };
      }

      if (cmd === "/topic") {
        if (!trimmedText) {
          return {
            errorStatus: 400,
            errorCode: "INVALID_COMMAND_ARGS",
            errorMessage: "Usage: /topic [new topic]",
          };
        }
        const perms = await resolveMemberChannelPermissions(
          client,
          { userId: params.userId, workspaceRole: params.workspaceRole },
          params.channelId,
        );
        if (
          !hasRole(params.workspaceRole, "admin") &&
          !perms?.hasCustomAdministrator &&
          !hasPermission(perms?.computedBits ?? 0n, Permissions.MANAGE_CHANNELS)
        ) {
          return {
            errorStatus: 403,
            errorCode: "FORBIDDEN",
            errorMessage: "MANAGE_CHANNELS permission required to change topic",
          };
        }
        await client.query(`UPDATE channels SET topic = $1 WHERE id = $2 AND workspace_id = $3`, [
          trimmedText.slice(0, 250),
          params.channelId,
          params.workspaceId,
        ]);
        const sysBody = `${params.userDisplayName} set the channel topic: ${trimmedText.slice(0, 250)}`;
        const posted = await postChannelMessage(client, {
          workspaceId: params.workspaceId,
          channelId: params.channelId,
          authorId: params.userId,
          body: sysBody,
          kind: "system",
        });
        return { posted, responseType: "in_channel" as const, text: sysBody };
      }

      if (cmd === "/status") {
        const parts = trimmedText.split(/\s+/).filter(Boolean);
        let emoji: string | null = null;
        let statusText: string | null = null;
        if (parts.length >= 2 && parts[0]!.length <= 8 && !/^[A-Za-z0-9]/.test(parts[0]!)) {
          emoji = parts[0]!;
          statusText = parts.slice(1).join(" ").slice(0, 100);
        } else if (trimmedText) {
          statusText = trimmedText.slice(0, 100);
        }
        await client.query(
          `UPDATE workspace_members
           SET custom_status_emoji = $3,
               custom_status_text = $4,
               custom_status_source = 'manual'
           WHERE workspace_id = $1 AND user_id = $2`,
          [params.workspaceId, params.userId, emoji, statusText],
        );
        return {
          posted: null,
          responseType: "ephemeral" as const,
          text: statusText
            ? `Status updated to: ${emoji ? `${emoji} ` : ""}${statusText}`
            : "Status cleared.",
        };
      }

      if (cmd === "/mcp") {
        const chRes = await client.query<{ name: string | null; topic: string | null }>(
          `SELECT name, topic FROM channels WHERE id = $1 AND workspace_id = $2`,
          [params.channelId, params.workspaceId],
        );
        const ch = chRes.rows[0];

        const canvasRes = await client.query<{ content: string | null }>(
          `SELECT content->>'text' AS content FROM channel_canvases WHERE channel_id = $1 AND workspace_id = $2 LIMIT 1`,
          [params.channelId, params.workspaceId],
        );
        const canvasContent = canvasRes.rows[0]?.content?.trim() ?? "";

        const pinsRes = await client.query<{ body: string }>(
          `SELECT body
           FROM messages
           WHERE channel_id = $1 AND workspace_id = $2 AND pinned_at IS NOT NULL AND deleted_at IS NULL
           ORDER BY pinned_at DESC
           LIMIT 5`,
          [params.channelId, params.workspaceId],
        );

        const recentRes = await client.query<{ author_name: string; body: string }>(
          `SELECT u.display_name AS author_name, m.body
           FROM messages m
           JOIN users u ON u.id = m.author_id
           WHERE m.channel_id = $1
             AND m.workspace_id = $2
             AND m.deleted_at IS NULL
             AND m.is_one_time_view = false
           ORDER BY m.created_at DESC
           LIMIT 5`,
          [params.channelId, params.workspaceId],
        );

        const sections: string[] = [
          `### MCP Context Export — #${ch?.name ?? "channel"}`,
          `**Topic:** ${ch?.topic?.trim() || "_No topic set_"}`,
        ];
        if (canvasContent) {
          sections.push(
            `**Canvas Summary:**\n${canvasContent.slice(0, 400)}${canvasContent.length > 400 ? "..." : ""}`,
          );
        }
        if (pinsRes.rows.length > 0) {
          sections.push(
            `**Pinned Messages (${pinsRes.rows.length}):**\n${pinsRes.rows.map((p) => `- ${p.body.slice(0, 140)}`).join("\n")}`,
          );
        }
        if (recentRes.rows.length > 0) {
          const chronological = [...recentRes.rows].reverse();
          sections.push(
            `**Recent Messages (${chronological.length}):**\n${chronological.map((m) => `- **${m.author_name}:** ${m.body.slice(0, 160)}`).join("\n")}`,
          );
        }

        return {
          posted: null,
          responseType: "ephemeral" as const,
          text: sections.join("\n\n"),
        };
      }

      if (cmd === "/help") {
        const customRes = await client.query<{
          command: string;
          description: string;
          usage_hint: string | null;
        }>(
          `SELECT command, description, usage_hint
           FROM slash_commands
           WHERE workspace_id = $1 AND is_active = true
           ORDER BY command ASC`,
          [params.workspaceId],
        );
        const lines = [
          "**Built-in Commands:**",
          ...BUILTIN_COMMANDS.map(
            (c) => `- \`${c.command}${c.usageHint ? ` ${c.usageHint}` : ""}\` — ${c.description}`,
          ),
        ];
        if (customRes.rows.length > 0) {
          lines.push("", "**Workspace Custom Commands:**");
          for (const c of customRes.rows) {
            lines.push(
              `- \`${c.command}${c.usage_hint ? ` ${c.usage_hint}` : ""}\` — ${c.description}`,
            );
          }
        }
        return {
          posted: null,
          responseType: "ephemeral" as const,
          text: lines.join("\n"),
        };
      }

      // Check workspace custom slash_commands
      const customRes = await client.query<CustomCommandRow>(
        `SELECT id, command, webhook_url, signing_secret, created_by
         FROM slash_commands
         WHERE workspace_id = $1 AND command = $2 AND is_active = true
         LIMIT 1`,
        [params.workspaceId, cmd],
      );
      const customRow = customRes.rows[0];
      if (!customRow) {
        return {
          errorStatus: 404,
          errorCode: "COMMAND_NOT_FOUND",
          errorMessage: `Unknown slash command: ${cmd}. Try /help.`,
        };
      }

      return { customRow };
    },
  );

  if ("errorStatus" in prep) {
    return {
      ok: false,
      status: prep.errorStatus ?? 400,
      code: prep.errorCode ?? "COMMAND_ERROR",
      message: prep.errorMessage ?? "Command failed",
    };
  }

  // Handle custom webhook outside DB transaction
  if ("customRow" in prep && prep.customRow) {
    const webhookRes = await dispatchCustomSlashCommand({
      commandRow: prep.customRow,
      encryptionKey: params.encryptionKey,
      workspaceId: params.workspaceId,
      channelId: params.channelId,
      userId: params.userId,
      userDisplayName: params.userDisplayName,
      command: cmd,
      text: trimmedText,
      fetchImpl: params.fetchImpl,
    });

    if (webhookRes.responseType === "in_channel") {
      const posted = await withTenantContext(
        params.pool,
        { workspaceId: params.workspaceId, userId: params.userId },
        async (_tx, client) => {
          return postChannelMessage(client, {
            workspaceId: params.workspaceId,
            channelId: params.channelId,
            authorId: params.userId,
            body: webhookRes.text || `${cmd} response`,
            kind: "user",
            blocks: webhookRes.blocks,
          });
        },
      );

      await publishWorkspaceEvent(params.valkey, {
        type: "message.created",
        workspaceId: params.workspaceId,
        channelId: params.channelId,
        data: { message: posted },
      });

      return {
        ok: true,
        result: {
          responseType: "in_channel",
          text: posted.body,
          blocks: posted.blocks,
          messageId: posted.id,
        },
      };
    }

    return {
      ok: true,
      result: {
        responseType: "ephemeral",
        text: webhookRes.text,
        blocks: webhookRes.blocks,
      },
    };
  }

  if (prep.posted) {
    await publishWorkspaceEvent(params.valkey, {
      type: "message.created",
      workspaceId: params.workspaceId,
      channelId: params.channelId,
      data: { message: prep.posted },
    });
  }

  return {
    ok: true,
    result: {
      responseType: prep.responseType,
      text: prep.text,
      messageId: prep.posted?.id,
    },
  };
}
