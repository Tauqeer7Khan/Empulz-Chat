import { z } from "zod";

export const signupSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    password: z.string().min(10, "Password must be at least 10 characters").max(128),
    displayName: z.string().trim().min(1, "Display name cannot be empty").max(64),
  })
  .strict();

export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    password: z.string().min(1, "Password is required").max(128),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

export const updateMeSchema = z
  .object({
    displayName: z.string().trim().min(1, "Display name cannot be empty").max(64),
  })
  .strict();

export type UpdateMeInput = z.infer<typeof updateMeSchema>;
