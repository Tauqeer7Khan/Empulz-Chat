import { z } from "zod";

export const CANVAS_MAX_TEXT_LENGTH = 100_000;

export const canvasContentSchema = z
  .object({
    format: z.literal("markdown-lite"),
    text: z
      .string()
      .max(CANVAS_MAX_TEXT_LENGTH, `Canvas text cannot exceed ${CANVAS_MAX_TEXT_LENGTH} characters`)
      .refine((val) => !val.includes("\u0000"), "Canvas text cannot contain NUL characters"),
  })
  .strict();

export type CanvasContent = z.infer<typeof canvasContentSchema>;

export const EMPTY_CANVAS_CONTENT: CanvasContent = {
  format: "markdown-lite",
  text: "",
};

export const CANVAS_MAX_EXPECTED_VERSION = 2_147_483_647;

export const putCanvasBodySchema = z
  .object({
    content: canvasContentSchema,
    expectedVersion: z.number().int().min(0).max(CANVAS_MAX_EXPECTED_VERSION),
  })
  .strict();

export type PutCanvasBodyInput = z.infer<typeof putCanvasBodySchema>;

export const canvasHistoryQuerySchema = z
  .object({
    cursor: z.string().uuid("Invalid cursor").optional(),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  })
  .strict();

export type CanvasHistoryQuery = z.infer<typeof canvasHistoryQuerySchema>;

export const channelCanvasDtoSchema = z.object({
  channelId: z.string().uuid(),
  content: canvasContentSchema,
  version: z.number().int().min(0),
  updatedBy: z.string().uuid().nullable(),
  updatedAt: z.string().nullable(),
});

export type ChannelCanvasDto = z.infer<typeof channelCanvasDtoSchema>;

export const canvasResponseSchema = z.object({
  canvas: channelCanvasDtoSchema,
});

export const canvasVersionDtoSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().min(1),
  content: canvasContentSchema,
  createdBy: z.string().uuid().nullable(),
  createdAt: z.string(),
});

export type CanvasVersionDto = z.infer<typeof canvasVersionDtoSchema>;

export const canvasHistoryResponseSchema = z.object({
  items: z.array(canvasVersionDtoSchema),
  nextCursor: z.string().uuid().nullable(),
});

export type CanvasHistoryResponseDto = z.infer<typeof canvasHistoryResponseSchema>;
