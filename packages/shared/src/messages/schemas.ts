import { z } from "zod";

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const textEncoder = new TextEncoder();

// Reject ASCII C0 control chars except \t (0x09) and \n (0x0A), plus DEL (0x7F) and C1 (0x80-0x9F)
// eslint-disable-next-line no-control-regex
const DISALLOWED_CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

const KEYCAP_EMOJI_REGEX = /^[#*0-9]\uFE0F?\u20E3$/u;
const FLAG_EMOJI_REGEX = /^\p{Regional_Indicator}{2}$/u;
const EXTENDED_PICT_GRAPHEME_REGEX =
  /^\p{Extended_Pictographic}(?:\p{Extended_Pictographic}|\u200D|\uFE0E|\uFE0F|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*$/u;

export const MAX_MESSAGE_BODY_LENGTH = 4000;
export const MAX_MESSAGE_MENTIONS = 20;
export const MAX_EMOJI_BYTES = 32;
export const MAX_DISTINCT_REACTIONS_PER_MESSAGE = 20;
export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "application/zip",
  "application/json",
] as const;

export type AllowedAttachmentMimeType = (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number];

export function isValidReactionEmoji(value: string): boolean {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  if (textEncoder.encode(value).byteLength > MAX_EMOJI_BYTES) {
    return false;
  }

  const segments = Array.from(graphemeSegmenter.segment(value));
  if (segments.length !== 1 || segments[0]?.segment !== value) {
    return false;
  }

  return (
    KEYCAP_EMOJI_REGEX.test(value) ||
    FLAG_EMOJI_REGEX.test(value) ||
    EXTENDED_PICT_GRAPHEME_REGEX.test(value)
  );
}

export const reactionEmojiSchema = z
  .string()
  .refine(
    isValidReactionEmoji,
    "Invalid emoji reaction: must be a single emoji grapheme (<= 32 UTF-8 bytes)",
  );

export const messageBodySchema = z
  .string()
  .trim()
  .min(1, "Message body is required")
  .max(
    MAX_MESSAGE_BODY_LENGTH,
    `Message body must be at most ${MAX_MESSAGE_BODY_LENGTH} characters`,
  )
  .refine(
    (val) => !DISALLOWED_CONTROL_CHARS.test(val),
    "Message body contains disallowed control characters",
  );

export const sendMessageSchema = z
  .object({
    clientMsgId: z.string().uuid("Invalid clientMsgId"),
    body: messageBodySchema,
    parentId: z.string().uuid("Invalid parentId").optional(),
    mentions: z
      .array(z.string().uuid("Invalid mentioned userId"))
      .max(MAX_MESSAGE_MENTIONS)
      .optional(),
    attachmentIds: z
      .array(z.string().uuid("Invalid attachmentId"))
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .optional(),
  })
  .strict();

export const createMessageSchema = sendMessageSchema;

export const presignAttachmentSchema = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(1, "File name is required")
      .max(255, "File name must be at most 255 characters")
      .refine(
        (val) => !DISALLOWED_CONTROL_CHARS.test(val),
        "File name contains disallowed control characters",
      ),
    fileSize: z.number().int().min(1).max(MAX_ATTACHMENT_SIZE_BYTES),
    mimeType: z.enum(ALLOWED_ATTACHMENT_MIME_TYPES),
  })
  .strict();

export const editMessageSchema = z
  .object({
    body: messageBodySchema,
  })
  .strict();

export const markChannelReadSchema = z
  .object({
    messageId: z.string().uuid("Invalid messageId"),
  })
  .strict();

export const listMessagesQuerySchema = z
  .object({
    before: z.string().uuid("Invalid before cursor").optional(),
    after: z.string().uuid("Invalid after cursor").optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict()
  .refine((q) => !(q.before && q.after), {
    message: "Cannot specify both before and after cursors",
  });

export const listThreadQuerySchema = z
  .object({
    cursor: z.string().uuid("Invalid cursor").optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const searchMessagesQuerySchema = z
  .object({
    q: z.string().trim().min(1, "Search query is required").max(200),
    channelId: z.string().uuid("Invalid channelId").optional(),
    authorId: z.string().uuid("Invalid authorId").optional(),
    before: z.string().uuid("Invalid before cursor").optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type CreateMessageInput = z.infer<typeof createMessageSchema>;
export type PresignAttachmentInput = z.infer<typeof presignAttachmentSchema>;
export type EditMessageInput = z.infer<typeof editMessageSchema>;
export type MarkChannelReadInput = z.infer<typeof markChannelReadSchema>;
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
export type ListThreadQuery = z.infer<typeof listThreadQuerySchema>;
export type SearchMessagesQuery = z.infer<typeof searchMessagesQuerySchema>;

export interface AttachmentDto {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  url: string;
  createdAt: Date | string;
}

export const sharedMessageDtoSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  authorId: z.string().uuid(),
  clientMsgId: z.string().uuid().optional(),
  author: z.object({
    displayName: z.string(),
  }),
  kind: z.enum(["user", "system"]),
  body: z.string().nullable(),
  parentId: z.string().uuid().nullable().optional(),
  replyCount: z.number().int().optional(),
  lastReplyAt: z.string().nullable().optional(),
  pinnedAt: z.string().nullable().optional(),
  pinnedBy: z.string().uuid().nullable().optional(),
  pinnedByName: z.string().nullable().optional(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  reactions: z
    .array(
      z.object({
        emoji: z.string(),
        count: z.number().int(),
        reactedByMe: z.boolean(),
      }),
    )
    .optional(),
  mentions: z.array(z.string().uuid()).optional(),
  attachments: z
    .array(
      z.object({
        id: z.string().uuid(),
        fileName: z.string(),
        fileSize: z.number().int(),
        mimeType: z.string(),
        url: z.string(),
        createdAt: z.string(),
      }),
    )
    .optional(),
});

export const threadMessagesResponseSchema = z.object({
  parentMessage: sharedMessageDtoSchema,
  replies: z.array(sharedMessageDtoSchema),
  nextCursor: z.string().uuid().nullable(),
});

export const pinnedMessagesResponseSchema = z.object({
  pinnedMessages: z.array(sharedMessageDtoSchema),
});

export interface SearchMessageItemDto {
  id: string;
  channelId: string;
  channelName: string | null;
  channelType: "public" | "private" | "dm";
  author: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  };
  body: string;
  createdAt: Date | string;
  editedAt: Date | string | null;
  attachments?: AttachmentDto[];
}

export interface SearchMessagesResponseDto {
  data: {
    items: SearchMessageItemDto[];
    nextCursor: string | null;
  };
}
