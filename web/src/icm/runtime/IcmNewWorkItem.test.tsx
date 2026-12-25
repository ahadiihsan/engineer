// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkflowRefInfo } from "../types";
import { CreateIcmWorkItemModal } from "./IcmNewWorkItem";

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks for a title only once it is missing", () => {
  const workflow = { id: "w", scope: "workspace", name: "Plan", latest_version: 1 } as unknown as WorkflowRefInfo;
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
