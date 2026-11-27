import { type z } from "@empulz/shared";

/**
 * Validates input data against a Zod schema.
 * Throws ZodError on failure, which is caught by Fastify central error handler (HTTP 400).
 */
export function validate<T>(schema: z.ZodType<T>, data: unknown): T {
  return schema.parse(data);
}
