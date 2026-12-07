export const Permissions = {
  ADMINISTRATOR: 1n << 0n,
  MANAGE_WORKSPACE: 1n << 1n,
  MANAGE_ROLES: 1n << 2n,
  MANAGE_CHANNELS: 1n << 3n,
  VIEW_CHANNEL: 1n << 4n,
  SEND_MESSAGES: 1n << 5n,
  MANAGE_MESSAGES: 1n << 6n,
  EMBED_LINKS: 1n << 7n,
  ATTACH_FILES: 1n << 8n,
  ADD_REACTIONS: 1n << 9n,
  MENTION_EVERYONE: 1n << 10n,
  MANAGE_THREADS: 1n << 11n,
  USE_VOICE: 1n << 12n,
  TIMEOUT_MEMBERS: 1n << 13n,
} as const;

export type PermissionKey = keyof typeof Permissions;

export const ALL_PERMISSIONS: bigint = Object.values(Permissions).reduce(
  (acc, bit) => acc | bit,
  0n,
);

export const DEFAULT_EVERYONE_PERMISSIONS: bigint =
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.EMBED_LINKS |
  Permissions.ATTACH_FILES |
  Permissions.ADD_REACTIONS;

export interface PermissionDescriptor {
  key: PermissionKey;
  label: string;
  description: string;
  bit: bigint;
}

export const PERMISSION_DESCRIPTORS: readonly PermissionDescriptor[] = [
  {
    key: "ADMINISTRATOR",
    label: "Administrator",
    description: "Full workspace access; bypasses all channel overwrites",
    bit: Permissions.ADMINISTRATOR,
  },
  {
    key: "MANAGE_WORKSPACE",
    label: "Manage Workspace",
    description: "Edit workspace settings and invites",
    bit: Permissions.MANAGE_WORKSPACE,
  },
  {
    key: "MANAGE_ROLES",
    label: "Manage Roles",
    description: "Create roles and manage channel permission overwrites",
    bit: Permissions.MANAGE_ROLES,
  },
  {
    key: "MANAGE_CHANNELS",
    label: "Manage Channels",
    description: "Create, edit, and archive channels",
    bit: Permissions.MANAGE_CHANNELS,
  },
  {
    key: "VIEW_CHANNEL",
    label: "View Channel",
    description: "View channel in sidebar and read message history",
    bit: Permissions.VIEW_CHANNEL,
  },
  {
    key: "SEND_MESSAGES",
    label: "Send Messages",
    description: "Post messages in channels",
    bit: Permissions.SEND_MESSAGES,
  },
  {
    key: "MANAGE_MESSAGES",
    label: "Manage Messages",
    description: "Delete or pin messages sent by other members",
    bit: Permissions.MANAGE_MESSAGES,
  },
  {
    key: "EMBED_LINKS",
    label: "Embed Links",
    description: "Show link previews for posted URLs",
    bit: Permissions.EMBED_LINKS,
  },
  {
    key: "ATTACH_FILES",
    label: "Attach Files",
    description: "Upload and attach files to messages",
    bit: Permissions.ATTACH_FILES,
  },
  {
    key: "ADD_REACTIONS",
    label: "Add Reactions",
    description: "React to messages with emoji",
    bit: Permissions.ADD_REACTIONS,
  },
  {
    key: "MENTION_EVERYONE",
    label: "Mention Everyone",
    description: "Use @everyone, @channel, and @here broadcasts",
    bit: Permissions.MENTION_EVERYONE,
  },
  {
    key: "MANAGE_THREADS",
    label: "Manage Threads",
    description: "Moderate thread replies",
    bit: Permissions.MANAGE_THREADS,
  },
  {
    key: "USE_VOICE",
    label: "Use Voice",
    description: "Join voice/huddle sessions",
    bit: Permissions.USE_VOICE,
  },
  {
    key: "TIMEOUT_MEMBERS",
    label: "Timeout Members",
    description: "Temporarily mute or timeout workspace members",
    bit: Permissions.TIMEOUT_MEMBERS,
  },
] as const;

export function parsePermissionBits(raw: string | bigint | null | undefined): bigint {
  if (typeof raw === "bigint") return raw;
  if (!raw) return 0n;
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  try {
    return BigInt(trimmed);
  } catch {
    return 0n;
  }
}

export function formatPermissionBits(bits: bigint): string {
  return bits.toString(10);
}
