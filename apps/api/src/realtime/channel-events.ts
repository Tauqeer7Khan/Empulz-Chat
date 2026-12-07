import crypto from "node:crypto";
import type { PoolClient } from "pg";

import type {
  AttachmentDto,
  MessageBlock,
  MessageUnfurlDto,
  ParsedMentionDto,
  SpecialMention,
} from "@empulz/shared";

export interface MemberJoinedEventPayload {
  workspaceId: string;
  channelId: string;
  userId: string;
}

export type ChannelEventType =
  | "message.created"
  | "message.edited"
  | "message.deleted"
  | "reaction.added"
  | "reaction.removed"
  | "pin.changed";

export interface AppendChannelEventParams {
  workspaceId: string;
  channelId: string;
  seq?: number;
  type: ChannelEventType;
  messageId?: string | null;
  actorUserId?: string | null;
  payload?: Record<string, unknown>;
}

/**
 * Atomically increments `channels.last_seq` inside the caller's active transaction
 * and returns the allocated per-channel monotonic sequence number.
 */
export async function allocateChannelSeq(
  client: Pick<PoolClient, "query">,
  channelId: string,
): Promise<number> {
  const res = await client.query<{ last_seq: string | number }>(
    `UPDATE channels
     SET last_seq = last_seq + 1
     WHERE id = $1
     RETURNING last_seq`,
    [channelId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error(`Channel ${channelId} not found when allocating seq`);
  }
  return Number(row.last_seq);
}

/**
 * Appends an IDs-only event row to `channel_events` inside the caller's active transaction.
 * Allocates a fresh per-channel `seq` when `params.seq` is not supplied.
 */
export async function appendChannelEvent(
  client: Pick<PoolClient, "query">,
  params: AppendChannelEventParams,
): Promise<number> {
  const seq = params.seq ?? (await allocateChannelSeq(client, params.channelId));
  await client.query(
    `INSERT INTO channel_events (
       workspace_id,
       channel_id,
       seq,
       type,
       message_id,
       actor_user_id,
       payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      params.workspaceId,
      params.channelId,
      seq,
      params.type,
      params.messageId ?? null,
      params.actorUserId ?? null,
      JSON.stringify(params.payload ?? {}),
    ],
  );
  return seq;
}

export interface ForwardedFromDto {
  messageId: string;
  channelId: string;
  channelName: string;
  authorId: string;
  authorName: string;
  originalSnippet: string;
  createdAt: string;
}

export interface PublicMessageDto {
  id: string;
  channelId: string;
  seq: number;
  authorId: string;
  author: {
    displayName: string;
  };
  kind: "user" | "system" | "poll";
  body: string | null;
  blocks?: MessageBlock[] | null;
  parentId?: string | null;
  replyCount?: number;
  lastReplyAt?: Date | string | null;
  pinnedAt?: Date | string | null;
  pinnedBy?: string | null;
  pinnedByName?: string | null;
  createdAt: Date | string;
  editedAt: Date | string | null;
  deletedAt: Date | string | null;
  ephemeralExpiresAt?: Date | string | null;
  isOneTimeView?: boolean;
  oneTimeViewedAt?: Date | string | null;
  forwardedFromMessageId?: string | null;
  forwardedFrom?: ForwardedFromDto | null;
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }>;
  mentions: string[];
  specialMentions?: SpecialMention[];
  parsedMentions?: ParsedMentionDto[];
  unfurls?: MessageUnfurlDto[];
  attachments?: AttachmentDto[];
}

export interface MessageDto extends PublicMessageDto {
  clientMsgId?: string;
}

export const channelEvents = {
  /**
   * Inserts a persisted system message ("joined the channel") inside the caller's active transaction.
   * Call ONLY when a new membership row was actually inserted (re-join no-op must not call this).
   * Caller must publish the returned message via `publishWorkspaceEvent(..., "message.created")` AFTER commit.
   */
  async onMemberJoined(
    client: PoolClient,
    payload: MemberJoinedEventPayload,
  ): Promise<PublicMessageDto | null> {
    const clientMsgId = crypto.randomUUID();
    const seq = await allocateChannelSeq(client, payload.channelId);
    const res = await client.query(
      `WITH inserted AS (
         INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
         VALUES ($1, $2, $3, $4, $5, 'system', 'joined the channel')
         RETURNING id, channel_id, seq, author_id, kind, body, edited_at, deleted_at, created_at
       )
       SELECT
         inserted.id,
         inserted.channel_id,
         inserted.seq,
         inserted.author_id,
         inserted.kind,
         inserted.body,
         inserted.edited_at,
         inserted.deleted_at,
         inserted.created_at,
         u.display_name AS author_display_name
       FROM inserted
       JOIN users u ON u.id = inserted.author_id`,
      [payload.workspaceId, payload.channelId, seq, payload.userId, clientMsgId],
    );

    const row = res.rows[0];
    if (!row) return null;

    await appendChannelEvent(client, {
      workspaceId: payload.workspaceId,
      channelId: payload.channelId,
      seq,
      type: "message.created",
      messageId: row.id,
      actorUserId: row.author_id,
      payload: { messageId: row.id, kind: row.kind },
    });

    return {
      id: row.id,
      channelId: row.channel_id,
      seq: Number(row.seq),
      authorId: row.author_id,
      author: { displayName: row.author_display_name },
      kind: row.kind,
      body: row.deleted_at ? null : row.body,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      deletedAt: row.deleted_at,
      reactions: [],
      mentions: [],
      unfurls: [],
      attachments: [],
    };
  },
};
