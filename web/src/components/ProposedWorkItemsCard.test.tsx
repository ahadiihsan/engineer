import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ProposedWorkItemsCard, parseProposedWorkItems } from "./ProposedWorkItemsCard";
import { parseProposedBranchSwitch } from "./ProposedBranchSwitchCard";

describe("parseProposedWorkItems", () => {
  it("parses direct tool arguments", () => {
    const parsed = parseProposedWorkItems({
      source_summary: "UI testing",
      items: [
        {
          id: "BUG-002",
          kind: "ISSUE",
          title: "Dummy work item for UI testing",
          description: "Test the ASCII stage artifact loader.",
          tags: ["ui-test", "dummy"],
          suggested_mode: "draft",
        },
      ],
    });

    expect(parsed).toEqual({
      sourceSummary: "UI testing",
      items: [
        {
          id: "BUG-002",
          kind: "ISSUE",
          title: "Dummy work item for UI testing",
          description: "Test the ASCII stage artifact loader.",
          tags: ["ui-test", "dummy"],
          depends_on: [],
          suggested_mode: "draft",
        },
      ],
    });
  });

  it("unwraps Codex mcpToolCall envelopes with object or JSON-string arguments", () => {
    const wrappedObject = parseProposedWorkItems({
      id: "call_123",
      type: "mcpToolCall",
      server: "engineer",
      tool: "propose_work_items",
      arguments: {
        items: [
          {
            id: "BUG-002",
            kind: "issue",
            title: "Dummy work item",
            description: "From Codex mcpToolCall.",
          },
        ],
      },
    });
    expect(wrappedObject?.items).toHaveLength(1);
    expect(wrappedObject?.items[0].id).toBe("BUG-002");
    expect(wrappedObject?.items[0].kind).toBe("ISSUE");

    const wrappedString = parseProposedWorkItems({
      type: "mcpToolCall",
      tool: "propose_work_items",
      arguments: JSON.stringify({
        items: [
          {
            id: "FEAT-010",
            kind: "FEATURE",
            title: "Stringified args",
            description: "Parsed cleanly.",
          },
        ],
      }),
    });
    expect(wrappedString?.items[0].id).toBe("FEAT-010");
  });

  it("unwraps MCP tool result output as fallback when tool input is empty", () => {
    const mcpResult = JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "proposed",
            source_summary: "Fallback test",
            items: [
              {
                id: "BUG-099",
                kind: "ISSUE",
                title: "Recovered from tool output",
                description: "Works even if an agent omitted rawInput.",
              },
            ],
          }),
        },
      ],
    });
    const parsed = parseProposedWorkItems(mcpResult);
    expect(parsed?.sourceSummary).toBe("Fallback test");
    expect(parsed?.items[0].id).toBe("BUG-099");
  });
});

describe("parseProposedBranchSwitch", () => {
  it("unwraps Codex mcpToolCall envelopes", () => {
    const parsed = parseProposedBranchSwitch({
      type: "mcpToolCall",
      tool: "propose_branch_switch",
      arguments: {
        branch: "feat/ascii-loader",
        create: true,
        reason: "Isolate UI testing",
      },
    });
    expect(parsed).toEqual({
      branch: "feat/ascii-loader",
      worktreePath: undefined,
      create: true,
      reason: "Isolate UI testing",
    });
  });
});

describe("ProposedWorkItemsCard persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    if (typeof globalThis.ResizeObserver === "undefined") {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    }
  });

  it("stays in created state after unmount and remount for the same session and callId", async () => {
    const createdItem = {
      id: "PINT-075-12",
      title: "Save card for payment schedule",
      type: "ISSUE" as const,
      stage: "brief" as const,
      draft: false,
      gates: {},
      tags: ["square"],
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [createdItem],
    });
    vi.stubGlobal("fetch", fetchMock);

    const props = {
      workspace: "ws-1",
      sessionId: "sess-1",
      callId: "call-1",
      sourceSummary: "PINT-075",
      initialItems: [
        {
          id: "PINT-075-12",
          kind: "ISSUE" as const,
          title: "Save card for payment schedule",
          description: "Card is not saved on Square Web.",
          tags: ["square"],
          suggested_mode: "brief" as const,
        },
      ],
    };

    const first = render(<ProposedWorkItemsCard {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Create 1 selected" }));

    await waitFor(() => {
      expect(screen.getByText(/Created 1 work item/)).toBeTruthy();
    });
    first.unmount();

    // Simulate returning to the same session.
    render(<ProposedWorkItemsCard {...props} />);
    expect(screen.getByText(/Created 1 work item/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create 1 selected" })).toBeNull();

    // A different tool call remains interactive.
    render(<ProposedWorkItemsCard {...props} callId="call-2" />);
    expect(screen.getByRole("button", { name: "Create 1 selected" })).toBeTruthy();
  });
});
