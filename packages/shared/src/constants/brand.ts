/**
 * SINGLE SOURCE OF TRUTH for all brand strings.
 * Never hardcode the product name anywhere else in the codebase.
 * A future rename must only require editing this file.
 */
export const BRAND = {
  name: "Empulz Chat",
  shortName: "Empulz",
  slug: "empulz-chat",
  packageScope: "@empulz",
  emailFromName: "Empulz Chat",
  webauthnRpName: "Empulz Chat",
} as const;

export const BRAND_NAME = BRAND.name;
