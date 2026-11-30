import { z } from "@empulz/shared";

export const LOGIN_DEMO_EMAIL_DOMAIN = "@empulz-demo.invalid" as const;

export const LOGIN_DEMO_ROLE_KEYS = ["owner", "admin", "moderator", "member"] as const;

export const loginDemoRoleSchema = z.enum(LOGIN_DEMO_ROLE_KEYS);

export type LoginDemoRoleKey = z.infer<typeof loginDemoRoleSchema>;

export interface LoginDemoPersona {
  key: LoginDemoRoleKey;
  label: "Owner" | "Admin" | "Moderator" | "Member";
  email: string;
  displayName: string;
  description: string;
}

export const LOGIN_DEMO_PERSONAS: readonly LoginDemoPersona[] = [
  {
    key: "owner",
    label: "Owner",
    email: "owner@empulz-demo.invalid",
    displayName: "Alex Mercer",
    description: "Workspace owner with full administrative and billing-free governance access",
  },
  {
    key: "admin",
    label: "Admin",
    email: "admin@empulz-demo.invalid",
    displayName: "Elena Rostova",
    description: "Workspace administrator managing channels, invites, and role requests",
  },
  {
    key: "moderator",
    label: "Moderator",
    email: "moderator@empulz-demo.invalid",
    displayName: "Marcus Vance",
    description: "Channel moderator overseeing engineering discussions and pinned items",
  },
  {
    key: "member",
    label: "Member",
    email: "member@empulz-demo.invalid",
    displayName: "Priya Nair",
    description: "Standard workspace member participating across public channels and DMs",
  },
] as const;

export interface LoginDemoRoleSummary {
  key: LoginDemoRoleKey;
  label: LoginDemoPersona["label"];
  description: string;
}

export const LOGIN_DEMO_ROLE_SUMMARIES: readonly LoginDemoRoleSummary[] = LOGIN_DEMO_PERSONAS.map(
  ({ key, label, description }) => ({
    key,
    label,
    description,
  }),
);

const PERSONA_BY_KEY = new Map<LoginDemoRoleKey, LoginDemoPersona>(
  LOGIN_DEMO_PERSONAS.map((persona) => [persona.key, persona]),
);

export function getLoginDemoPersona(role: LoginDemoRoleKey): LoginDemoPersona {
  const persona = PERSONA_BY_KEY.get(role);
  if (!persona) {
    throw new Error(`Unknown Login Demo role: ${role}`);
  }
  return persona;
}
