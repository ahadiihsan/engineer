import { describe, it, expect } from "vitest";
import { parseProposedWorkItems } from "./ProposedWorkItemsCard";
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
