// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatSocket, chatSnapshot, stubBrowser } from "../../testing/chatSocket";
import type { WorkflowRefInfo } from "../types";
import { CreateIcmWorkItemModal, IcmIntakeChatModal } from "./IcmNewWorkItem";

const workflow = { id: "w", scope: "workspace", name: "Plan", latest_version: 1 } as unknown as WorkflowRefInfo;

beforeEach(() => {
  stubBrowser();
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks for a title only once it is missing", () => {
  render(
    <CreateIcmWorkItemModal
      isOpen workspaces={["demo"]} defaultWorkspaceId="demo" appliedWorkflow={workflow}
      onCreated={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.getByRole("dialog", { name: "New Work Item" })).toBeTruthy();
  expect(screen.queryByText("Enter a title.")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Create work item" }));
  expect(screen.queryByText("Enter a title.")).not.toBeNull();

  fireEvent.change(screen.getByRole("textbox", { name: /^Title/ }), { target: { value: "Greet groups" } });
  expect(screen.queryByText("Enter a title.")).toBeNull();
});

// Each agent puts the name of the server in front in its own way.
it.each(["mcp__engineer__icm_propose_work_items", "engineer_icm_propose_work_items", "icm_propose_work_items"])(
  "shows the items an agent proposes with %s, and creates nothing by itself",
  async (name) => {
    render(<IcmIntakeChatModal isOpen workspaceId="demo" appliedWorkflow={workflow} onCreated={() => {}} onClose={() => {}} />);
    const input = { items: [{ title: "Thank groups", objective: "Add thankAll" }] };
    ChatSocket.last.receive(chatSnapshot("s1", {
      messages: [{ id: "a1", role: "assistant", created_at: "", blocks: [{ type: "tool_call", call_id: "c1", name, input }] }],
    }));
    expect(await screen.findByRole("checkbox", { name: "Select Thank groups" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create 1 work item" })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === "POST")).toEqual([]);
  },
);
