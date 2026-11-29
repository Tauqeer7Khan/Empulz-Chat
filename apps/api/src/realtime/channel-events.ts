import crypto from "node:crypto";
import type { PoolClient } from "pg";

import type {
  AttachmentDto,
  MessageUnfurlDto,
  ParsedMentionDto,
  SpecialMention,
} from "@empulz/shared";

export interface MemberJoinedEventPayload {
  workspaceId: string;
  channelId: string;
  userId: string;
}

export interface PublicMessageDto {
  id: string;
  channelId: string;
  authorId: string;
  author: {
    displayName: string;
  };
  kind: "user" | "system";
  body: string | null;
  parentId?: string | null;
  replyCount?: number;
  lastReplyAt?: Date | string | null;
  pinnedAt?: Date | string | null;
  pinnedBy?: string | null;
  pinnedByName?: string | null;
  createdAt: Date | string;
  editedAt: Date | string | null;
  deletedAt: Date | string | null;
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
    const res = await client.query(
      `WITH inserted AS (
         INSERT INTO messages (workspace_id, channel_id, author_id, client_msg_id, kind, body)
         VALUES ($1, $2, $3, $4, 'system', 'joined the channel')
         RETURNING id, channel_id, author_id, kind, body, edited_at, deleted_at, created_at
       )
       SELECT
         inserted.id,
         inserted.channel_id,
         inserted.author_id,
         inserted.kind,
         inserted.body,
         inserted.edited_at,
         inserted.deleted_at,
         inserted.created_at,
         u.display_name AS author_display_name
       FROM inserted
       JOIN users u ON u.id = inserted.author_id`,
      [payload.workspaceId, payload.channelId, payload.userId, clientMsgId],
    );

    const row = res.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      channelId: row.channel_id,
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
