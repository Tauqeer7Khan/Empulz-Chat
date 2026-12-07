import type { PoolClient } from "pg";

/**
 * Checks whether an email address matches the workspace's `invite_allowlist`.
 * Returns `true` if no allowlist entries exist for the workspace, or if the email
 * or its domain matches at least one allowlisted entry.
 */
export async function isEmailAllowedByWorkspaceAllowlist(
  client: PoolClient,
  workspaceId: string,
  email: string,
): Promise<boolean> {
  const res = await client.query<{ domain_or_email: string }>(
    `SELECT domain_or_email
     FROM invite_allowlist
     WHERE workspace_id = $1`,
    [workspaceId],
  );
  if (res.rows.length === 0) {
    return true;
  }

  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  const domain = atIndex !== -1 ? normalized.slice(atIndex + 1) : "";

  return res.rows.some((row) => {
    const pattern = row.domain_or_email.trim().toLowerCase();
    if (!pattern) return false;
    if (pattern === normalized) return true;
    if (!domain) return false;
    return pattern === domain || pattern === `@${domain}`;
  });
}
