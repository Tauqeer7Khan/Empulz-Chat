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
export const SPECIAL_MENTIONS = ["channel", "here", "everyone"] as const;
export type SpecialMention = (typeof SPECIAL_MENTIONS)[number];
export const specialMentionSchema = z.enum(SPECIAL_MENTIONS);

export const parsedMentionDtoSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("user"),
    id: z.string().uuid(),
    name: z.string(),
  }),
  z.object({
    type: z.literal("broadcast"),
    handle: specialMentionSchema,
  }),
]);
export type ParsedMentionDto = z.infer<typeof parsedMentionDtoSchema>;

function isAsciiWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isMentionTerminator(rest: string, matchLen: number): boolean {
  const nextChar = rest[matchLen];
  if (nextChar === undefined) return true;
  if (nextChar === ".") {
    // Reject email/domain patterns like @channel.com
    return !isAsciiWordChar(rest[matchLen + 1]);
  }
  return !isAsciiWordChar(nextChar) && nextChar !== "@";
}

/**
 * ReDoS-safe O(n) scanner for `@channel`, `@here`, and `@everyone` mentions.
 * Ignores fenced code blocks, inline code spans, and email/domain lookalikes.
 */
export function extractSpecialMentions(body: string): SpecialMention[] {
  const found = new Set<SpecialMention>();
  let i = 0;

  while (i < body.length) {
    if (body.startsWith("```", i)) {
      const endFence = body.indexOf("```", i + 3);
      if (endFence !== -1) {
        i = endFence + 3;
        continue;
      }
    }

    if (body[i] === "`") {
      const endCode = body.indexOf("`", i + 1);
      if (endCode > i + 1 && !body.slice(i + 1, endCode).includes("\n")) {
        i = endCode + 1;
        continue;
      }
    }

    if (body[i] === "@" && (i === 0 || !isAsciiWordChar(body[i - 1]))) {
      const rest = body.slice(i + 1);
      const lowerRest = rest.slice(0, 9).toLowerCase();
      for (const handle of SPECIAL_MENTIONS) {
        if (lowerRest.startsWith(handle) && isMentionTerminator(rest, handle.length)) {
          found.add(handle);
          i += 1 + handle.length;
          break;
        }
      }
      if (found.size === SPECIAL_MENTIONS.length) {
        break;
      }
    }

    i += 1;
  }

  return Array.from(found);
}

/**
 * ReDoS-safe O(n) scanner matching `@roleName` or `@role-slug` against mentionable workspace roles.
 */
export function extractRoleMentions(body: string, mentionableRoleNames: string[]): string[] {
  if (mentionableRoleNames.length === 0) return [];
  const normalizedTargets = mentionableRoleNames.map((name) => ({
    name,
    lower: name.toLowerCase(),
    slug: name.toLowerCase().replace(/\s+/g, "-"),
  }));

  const matched = new Set<string>();
  let i = 0;

  while (i < body.length) {
    if (body.startsWith("```", i)) {
      const endFence = body.indexOf("```", i + 3);
      if (endFence !== -1) {
        i = endFence + 3;
        continue;
      }
    }

    if (body[i] === "`") {
      const endCode = body.indexOf("`", i + 1);
      if (endCode > i + 1 && !body.slice(i + 1, endCode).includes("\n")) {
        i = endCode + 1;
        continue;
      }
    }

    if (body[i] === "@" && (i === 0 || !isAsciiWordChar(body[i - 1]))) {
      const rest = body.slice(i + 1);
      const lowerRest = rest.slice(0, 68).toLowerCase();
      for (const target of normalizedTargets) {
        const candidateLen = lowerRest.startsWith(target.lower)
          ? target.lower.length
          : lowerRest.startsWith(target.slug)
            ? target.slug.length
            : 0;
        if (candidateLen > 0 && isMentionTerminator(rest, candidateLen)) {
          matched.add(target.name);
          i += 1 + candidateLen;
          break;
        }
      }
    }

    i += 1;
  }

  return Array.from(matched);
}

/**
 * ReDoS-safe O(n) parser returning deduplicated broadcast (`@channel`, `@here`, `@everyone`)
 * and known member mentions without regex backtracking.
 */
export function parseMessageMentions(
  body: string,
  members: Array<{ id: string; displayName: string }> = [],
): {
  specialMentions: SpecialMention[];
  userMentions: Array<{ id: string; name: string }>;
  parsedMentions: ParsedMentionDto[];
} {
  const specialSet = new Set<SpecialMention>();
  const userMap = new Map<string, string>();
  const sortedMembers = [...members]
    .filter((m) => m.displayName.trim().length > 0)
    .sort((a, b) => b.displayName.length - a.displayName.length);

  let i = 0;
  while (i < body.length) {
    if (body.startsWith("```", i)) {
      const endFence = body.indexOf("```", i + 3);
      if (endFence !== -1) {
        i = endFence + 3;
        continue;
      }
    }

    if (body[i] === "`") {
      const endCode = body.indexOf("`", i + 1);
      if (endCode > i + 1 && !body.slice(i + 1, endCode).includes("\n")) {
        i = endCode + 1;
        continue;
      }
    }

    if (body[i] === "@" && (i === 0 || !isAsciiWordChar(body[i - 1]))) {
      const rest = body.slice(i + 1);
      const lowerHead = rest.slice(0, 9).toLowerCase();
      let matched = false;

      for (const handle of SPECIAL_MENTIONS) {
        if (lowerHead.startsWith(handle) && isMentionTerminator(rest, handle.length)) {
          specialSet.add(handle);
          i += 1 + handle.length;
          matched = true;
          break;
        }
      }

      if (matched) continue;

      for (const member of sortedMembers) {
        if (
          rest.startsWith(member.displayName) &&
          isMentionTerminator(rest, member.displayName.length)
        ) {
          if (!userMap.has(member.id) && userMap.size < MAX_MESSAGE_MENTIONS) {
            userMap.set(member.id, member.displayName);
          }
          i += 1 + member.displayName.length;
          matched = true;
          break;
        }
      }

      if (matched) continue;
    }

    i += 1;
  }

  const specialMentions = Array.from(specialSet);
  const userMentions = Array.from(userMap.entries()).map(([id, name]) => ({ id, name }));
  const parsedMentions: ParsedMentionDto[] = [
    ...userMentions.map((u) => ({ type: "user" as const, id: u.id, name: u.name })),
    ...specialMentions.map((handle) => ({ type: "broadcast" as const, handle })),
  ];

  return { specialMentions, userMentions, parsedMentions };
}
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
    ephemeralTtlSeconds: z
      .union([z.literal(60), z.literal(3600), z.literal(86400), z.literal(604800)])
      .optional(),
    isOneTimeView: z.boolean().optional(),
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

export const UNDO_SEND_MS = 5000 as const;

export const listChannelEventsQuerySchema = z
  .object({
    after_seq: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export const listMessageEditsQuerySchema = z
  .object({
    cursor: z.string().uuid("Invalid cursor").optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const listUnreadsQuerySchema = z
  .object({
    cursor: z.string().uuid("Invalid cursor").optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();

export const listMentionsReactionsQuerySchema = z
  .object({
    cursor: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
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

export const MEDIA_PROCESSING_QUEUE_NAME = "media_processing" as const;

export const mediaProcessingJobSchema = z
  .object({
    attachmentId: z.string().uuid(),
    workspaceId: z.string().uuid(),
    storageKey: z.string().min(1),
    mimeType: z.string().min(1),
  })
  .strict();

export type MediaProcessingJobPayload = z.infer<typeof mediaProcessingJobSchema>;

export interface AttachmentDto {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  url: string;
  thumbnailUrl?: string | null;
  width?: number | null;
  height?: number | null;
  quarantineStatus?: "pending" | "clean" | "infected";
  createdAt: Date | string;
}

export const SCHEDULED_MESSAGE_QUEUE_NAME = "scheduled_messages";

export const createScheduledMessageSchema = z
  .object({
    body: z.string().trim().min(1, "Message body is required").max(4000, "Message too long"),
    scheduledFor: z.string().datetime({ offset: true }),
  })
  .strict();
export type CreateScheduledMessageInput = z.infer<typeof createScheduledMessageSchema>;

export const scheduledMessageJobSchema = z.object({
  scheduledMessageId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  userId: z.string().uuid(),
});
export type ScheduledMessageJobPayload = z.infer<typeof scheduledMessageJobSchema>;

export const scheduledMessageDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  userId: z.string().uuid(),
  body: z.string(),
  scheduledFor: z.string(),
  status: z.enum(["pending", "sent", "cancelled", "failed"]),
  createdAt: z.string(),
});
export type ScheduledMessageDto = z.infer<typeof scheduledMessageDtoSchema>;

export const createPollSchema = z
  .object({
    question: z.string().trim().min(1, "Question is required").max(300, "Question too long"),
    options: z
      .array(z.string().trim().min(1, "Option cannot be empty").max(150, "Option too long"))
      .min(2, "At least 2 options are required")
      .max(10, "At most 10 options are allowed"),
    isMultipleChoice: z.boolean().optional(),
    isAnonymous: z.boolean().optional(),
    closesInSeconds: z
      .number()
      .int()
      .min(60)
      .max(60 * 60 * 24 * 30)
      .optional(),
  })
  .strict();
export type CreatePollInput = z.infer<typeof createPollSchema>;

export const votePollSchema = z
  .object({
    optionIds: z.array(z.string().uuid("Invalid option ID")).min(1).max(10),
  })
  .strict();
export type VotePollInput = z.infer<typeof votePollSchema>;

export const pollOptionDtoSchema = z.object({
  id: z.string().uuid(),
  text: z.string(),
  position: z.number().int(),
  voteCount: z.number().int(),
  voters: z
    .array(
      z.object({
        userId: z.string().uuid(),
        displayName: z.string(),
      }),
    )
    .optional(),
});
export type PollOptionDto = z.infer<typeof pollOptionDtoSchema>;

export const pollDtoSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  messageId: z.string().uuid(),
  creatorId: z.string().uuid(),
  question: z.string(),
  isMultipleChoice: z.boolean(),
  isAnonymous: z.boolean(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
  totalVotes: z.number().int(),
  userVotes: z.array(z.string().uuid()),
  options: z.array(pollOptionDtoSchema),
});
export type PollDto = z.infer<typeof pollDtoSchema>;

export const sharedMessageDtoSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  seq: z.number().int().positive().optional(),
  authorId: z.string().uuid(),
  clientMsgId: z.string().uuid().optional(),
  author: z.object({
    displayName: z.string(),
  }),
  kind: z.enum(["user", "system", "poll"]),
  body: z.string().nullable(),
  poll: pollDtoSchema.nullable().optional(),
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
  specialMentions: z.array(specialMentionSchema).optional(),
  parsedMentions: z.array(parsedMentionDtoSchema).optional(),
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
