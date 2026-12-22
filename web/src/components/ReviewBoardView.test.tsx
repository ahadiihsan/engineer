// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewBoardView } from "./ReviewBoardView";
import type { WorkItemSummary } from "../types";

afterEach(() => {
  cleanup();
});

const itemA: WorkItemSummary = {
  workspace: "alpha",
  id: "BUG-072",
  title: "Alpha bug",
  type: "ISSUE",
  stage: "brief",
  gate: "awaiting_approval",
  rewind_target: null,
  artifacts: ["brief.md"],
  tickets: [],
  active_ticket: null,
  draft: false,
  github_linked: false,
  archived: false,
};

const itemB: WorkItemSummary = {
  workspace: "beta",
  id: "BUG-072",
  title: "Beta bug",
  type: "ISSUE",
  stage: "brief",
  gate: "awaiting_approval",
  rewind_target: null,
  artifacts: ["brief.md"],
  tickets: [],
  active_ticket: null,
  draft: false,
  github_linked: false,
  archived: false,
};

it("scopes selection and approve action to the item workspace when IDs match", () => {
  const onSelectItem = vi.fn();
  const onRunItemAction = vi.fn();
  render(
    <ReviewBoardView
      reviewItems={[itemA, itemB]}
      activeReviewItem={itemB}
      reviewFile="brief.md"
      reviewPreview={{ key: '["beta","BUG-072","brief.md"]', status: "loaded", content: "Beta brief" }}
      canApproveReview
      statusMsg=""
      theme="light"
      actionFocus=""
      stageBadgeLabel={(stage) => stage}
      onBackToBoard={() => {}}
      onSelectItem={onSelectItem}
      onOpenWorkspace={() => {}}
      onRunItemAction={onRunItemAction}
    />,
  );

  const buttons = screen.getAllByRole("button", { name: /BUG-072/ });
  expect(buttons).toHaveLength(2);
  expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(buttons[0]);
  expect(onSelectItem).toHaveBeenCalledWith(itemA);

  fireEvent.click(screen.getByRole("button", { name: /Approve & Advance/ }));
  expect(onRunItemAction).toHaveBeenCalledWith("beta", "BUG-072", "approve-advance");
});

it("scopes rewind actions to the active review item workspace", () => {
  const onRunItemAction = vi.fn();
  const rewindItem: WorkItemSummary = { ...itemB, gate: "rewind_required" };
  render(
    <ReviewBoardView
      reviewItems={[itemA, rewindItem]}
      activeReviewItem={rewindItem}
      reviewFile="brief.md"
      reviewPreview={{ key: '["beta","BUG-072","brief.md"]', status: "loaded", content: "Beta brief" }}
      canApproveReview={false}
      statusMsg=""
      theme="light"
      actionFocus=""
      stageBadgeLabel={(stage) => stage}
      onBackToBoard={() => {}}
      onSelectItem={() => {}}
      onOpenWorkspace={() => {}}
      onRunItemAction={onRunItemAction}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Override" }));
  expect(onRunItemAction).toHaveBeenCalledWith("beta", "BUG-072", "rewind-resolve", { apply: false });

  fireEvent.click(screen.getByRole("button", { name: /Approve Patch & Rewind/ }));
  expect(onRunItemAction).toHaveBeenCalledWith("beta", "BUG-072", "rewind-resolve", { apply: true });
});

it("distinguishes missing artifacts from read errors and preserves content on transient failure", () => {
  const { rerender } = render(
    <ReviewBoardView
      reviewItems={[itemB]}
      activeReviewItem={itemB}
      reviewFile="brief.md"
      reviewPreview={{ key: "k", status: "missing", content: null }}
      canApproveReview={false}
      statusMsg=""
      theme="light"
      actionFocus=""
      stageBadgeLabel={(stage) => stage}
      onBackToBoard={() => {}}
      onSelectItem={() => {}}
      onOpenWorkspace={() => {}}
      onRunItemAction={() => {}}
    />,
  );
  expect(screen.getByText("No stage artifact available.")).toBeTruthy();

  rerender(
    <ReviewBoardView
      reviewItems={[itemB]}
      activeReviewItem={itemB}
      reviewFile="brief.md"
      reviewPreview={{ key: "k", status: "error", content: null, error: "Server error (500)" }}
      canApproveReview={false}
      statusMsg=""
      theme="light"
      actionFocus=""
      stageBadgeLabel={(stage) => stage}
      onBackToBoard={() => {}}
      onSelectItem={() => {}}
      onOpenWorkspace={() => {}}
      onRunItemAction={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Server error (500)");
  expect(screen.queryByText("No stage artifact available.")).toBeNull();

  rerender(
    <ReviewBoardView
      reviewItems={[itemB]}
      activeReviewItem={itemB}
      reviewFile="brief.md"
      reviewPreview={{ key: "k", status: "error", content: "Preserved beta preview", error: "Refresh failed" }}
      canApproveReview
      statusMsg=""
      theme="light"
      actionFocus=""
      stageBadgeLabel={(stage) => stage}
      onBackToBoard={() => {}}
      onSelectItem={() => {}}
      onOpenWorkspace={() => {}}
      onRunItemAction={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Refresh failed");
  expect(screen.getByText("Preserved beta preview")).toBeTruthy();
});
