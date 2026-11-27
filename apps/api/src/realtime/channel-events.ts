/**
 * Real-time channel event seams.
 *
 * Demo Debt (DC-2b):
 * Messages table does not exist yet.
 * onMemberJoined is a no-op seam that will be implemented in DC-3 to persist
 * system messages ("<user> joined the channel") in the messages table.
 */

export interface MemberJoinedEventPayload {
  workspaceId?: string;
  channelId: string;
  userId: string;
}

export const channelEvents = {
  async onMemberJoined(_txOrClient: unknown, _payload: MemberJoinedEventPayload): Promise<void> {
    // No-op seam for DC-2b. DC-3 will insert system message.
  },
};
