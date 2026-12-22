// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskDiffReview } from "./TaskDiffReview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("blocks dirty worktree merges and lets the user ask the agent to commit", async () => {
  const diff = {
    task_branch: "tasks/ITEM/T1",
    trunk_branch: "work/ITEM",
    total_additions: 0,
    total_deletions: 0,
    files_changed: 0,
    uncommitted_changes: true,
    commits: [],
    files: [],
  };
  const fetchMock = vi.fn(async (url: string) =>
    Response.json(url.includes("/diff?") ? diff : {}),
  );
  vi.stubGlobal("fetch", fetchMock);
  const onUpdated = vi.fn(async () => {});
  render(
    <TaskDiffReview
      workspace="demo"
      itemId="ITEM"
      ticketFile="T1.md"
      execState="awaiting_review"
      onUpdated={onUpdated}
    />,
  );

  const commit = await screen.findByRole("button", { name: "Ask Agent to Commit" });
  const merge = screen.getByRole<HTMLButtonElement>("button", { name: "Approve & Merge" });
  expect(merge.disabled).toBe(true);
  fireEvent.click(commit);
  await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/work-items/ITEM/tickets/T1.md/request-changes?workspace=demo",
    expect.objectContaining({
      method: "POST",
      body: expect.stringContaining("commit only the changes for this ticket"),
    }),
  );

  diff.uncommitted_changes = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(merge.disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "Ask Agent to Commit" })).toBeNull();
});
