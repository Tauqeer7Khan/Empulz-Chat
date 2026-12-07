import { z } from "zod";

export const plainTextObjectSchema = z.object({
  type: z.literal("plain_text"),
  text: z.string().min(1).max(3000),
});

export const mrkdwnTextObjectSchema = z.object({
  type: z.enum(["mrkdwn", "plain_text"]),
  text: z.string().min(1).max(3000),
});

export const buttonElementSchema = z.object({
  type: z.literal("button"),
  text: plainTextObjectSchema,
  action_id: z.string().min(1).max(255),
  value: z.string().max(2000).optional(),
  style: z.enum(["primary", "danger", "default"]).optional(),
});

export const selectOptionSchema = z.object({
  text: plainTextObjectSchema,
  value: z.string().min(1).max(2000),
});

export const selectElementSchema = z.object({
  type: z.literal("static_select"),
  placeholder: plainTextObjectSchema.optional(),
  action_id: z.string().min(1).max(255),
  options: z.array(selectOptionSchema).min(1).max(100),
});

export const blockElementSchema = z.union([buttonElementSchema, selectElementSchema]);

export const headerBlockSchema = z.object({
  type: z.literal("header"),
  text: plainTextObjectSchema,
});

export const sectionBlockSchema = z.object({
  type: z.literal("section"),
  text: mrkdwnTextObjectSchema.optional(),
  fields: z
    .array(
      z.object({
        type: z.enum(["mrkdwn", "plain_text"]).default("mrkdwn"),
        text: z.string().min(1).max(2000),
      }),
    )
    .max(10)
    .optional(),
  accessory: blockElementSchema.optional(),
});

export const dividerBlockSchema = z.object({
  type: z.literal("divider"),
});

export const actionsBlockSchema = z.object({
  type: z.literal("actions"),
  elements: z.array(blockElementSchema).min(1).max(25),
});

export const contextElementSchema = z.object({
  type: z.enum(["mrkdwn", "plain_text", "image"]),
  text: z.string().max(2000).optional(),
  image_url: z.string().url().max(2000).optional(),
  alt_text: z.string().max(255).optional(),
});

export const contextBlockSchema = z.object({
  type: z.literal("context"),
  elements: z.array(contextElementSchema).min(1).max(10),
});

export const messageBlockSchema = z.discriminatedUnion("type", [
  headerBlockSchema,
  sectionBlockSchema,
  dividerBlockSchema,
  actionsBlockSchema,
  contextBlockSchema,
]);

export const messageBlocksSchema = z.array(messageBlockSchema).max(50);

export type PlainTextObject = z.infer<typeof plainTextObjectSchema>;
export type MrkdwnTextObject = z.infer<typeof mrkdwnTextObjectSchema>;
export type ButtonElement = z.infer<typeof buttonElementSchema>;
export type SelectOption = z.infer<typeof selectOptionSchema>;
export type SelectElement = z.infer<typeof selectElementSchema>;
export type BlockElement = z.infer<typeof blockElementSchema>;
export type HeaderBlock = z.infer<typeof headerBlockSchema>;
export type SectionBlock = z.infer<typeof sectionBlockSchema>;
export type DividerBlock = z.infer<typeof dividerBlockSchema>;
export type ActionsBlock = z.infer<typeof actionsBlockSchema>;
export type ContextElement = z.infer<typeof contextElementSchema>;
export type ContextBlock = z.infer<typeof contextBlockSchema>;
export type MessageBlock = z.infer<typeof messageBlockSchema>;
