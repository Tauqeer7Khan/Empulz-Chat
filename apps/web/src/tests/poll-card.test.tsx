import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { PollDto } from "@empulz/shared";
import { PollCard } from "../components/messages/poll-card";

const mockVotePoll = vi.fn();
const mockClosePoll = vi.fn();

vi.mock("../lib/messages-api", () => ({
  votePoll: (...args: unknown[]) => mockVotePoll(...args),
  closePoll: (...args: unknown[]) => mockClosePoll(...args),
}));

const samplePoll: PollDto = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  channelId: "33333333-3333-4333-8333-333333333333",
  messageId: "44444444-4444-4444-8444-444444444444",
  creatorId: "55555555-5555-4555-8555-555555555555",
  question: "Where should we eat?",
  isMultipleChoice: false,
  isAnonymous: false,
  closedAt: null,
  createdAt: new Date().toISOString(),
  totalVotes: 2,
  userVotes: [],
  options: [
    {
      id: "aaaa1111-1111-4111-8111-111111111111",
      text: "Tacos",
      position: 0,
      voteCount: 1,
    },
    {
      id: "bbbb2222-2222-4222-8222-222222222222",
      text: "Sushi",
      position: 1,
      voteCount: 1,
    },
  ],
};

describe("PollCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders options with percentages and submits a vote on click", async () => {
    mockVotePoll.mockResolvedValue({
      ...samplePoll,
      totalVotes: 3,
      userVotes: [samplePoll.options[0]!.id],
      options: [{ ...samplePoll.options[0]!, voteCount: 2 }, samplePoll.options[1]!],
    });

    render(
      <PollCard
        poll={samplePoll}
        workspaceId={samplePoll.workspaceId}
        currentUserId={samplePoll.creatorId}
        myRole="owner"
      />,
    );

    expect(screen.getByText("Where should we eat?")).toBeInTheDocument();
    expect(screen.getByText("2 votes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Tacos/i }));

    await waitFor(() => {
      expect(mockVotePoll).toHaveBeenCalledWith(samplePoll.workspaceId, samplePoll.id, [
        samplePoll.options[0]!.id,
      ]);
    });
    expect(screen.getByText("3 votes")).toBeInTheDocument();
  });

  it("allows creator to end the poll", async () => {
    mockClosePoll.mockResolvedValue({
      ...samplePoll,
      closedAt: new Date().toISOString(),
    });

    render(
      <PollCard
        poll={samplePoll}
        workspaceId={samplePoll.workspaceId}
        currentUserId={samplePoll.creatorId}
        myRole="member"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "End Poll" }));

    await waitFor(() => {
      expect(mockClosePoll).toHaveBeenCalledWith(samplePoll.workspaceId, samplePoll.id);
    });
    expect(screen.getByText("Closed")).toBeInTheDocument();
  });
});
