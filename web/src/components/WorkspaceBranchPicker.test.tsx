// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceBranchPicker } from "./WorkspaceBranchPicker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["Cancel", "Switch branch"])("respects %s in the dirty checkout dialog", async (action) => {
  vi.stubGlobal("CSS", { escape: String });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const attempts: unknown[] = [];
  const switched = vi.fn();
  const status = {
    is_repo: true, dirty: true, current_branch: "main", path: "/repo",
    branches: [{ name: "main", is_current: true }, { name: "develop" }], worktrees: [],
  };
  vi.stubGlobal("fetch", async (_url: string, options?: RequestInit) => {
    if (!options?.body) return Response.json(status);
    const payload = JSON.parse(String(options.body));
    attempts.push(payload);
    return payload.confirmed_path
      ? Response.json({ ...status, current_branch: "develop" })
      : Response.json({
          checkout: "/repo", current: "main",
          files: [
            { path: "src/example.ts", status: " M", overlaps: true },
            { path: "notes.txt", status: "??", overlaps: false },
          ],
        }, { status: 409 });
  });
  render(<WorkspaceBranchPicker workspace="demo" currentBranch="main" onSwitched={switched} />);
  fireEvent.click(screen.getByLabelText("Switch workspace branch or worktree"));
  fireEvent.click(await screen.findByText("develop"));
  const prompt = await screen.findByRole("alertdialog");
  expect(within(prompt).getByText("/repo")).toBeTruthy();
  expect(screen.queryByText("Branch & worktree")).toBeNull();
  fireEvent.click(within(prompt).getByText("src/example.ts"));
  expect(within(prompt).getByText("Unstaged · Modified")).toBeTruthy();
  expect(within(prompt).getByText("notes.txt")).toBeTruthy();
  fireEvent.click(within(prompt).getByLabelText("Overlapping files only"));
  expect(within(prompt).queryByText("notes.txt")).toBeNull();
  fireEvent.click(within(prompt).getByText(action));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  if (action === "Cancel") {
    expect(attempts).toEqual([{ branch: "develop" }]);
    expect(switched).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(switched).toHaveBeenCalledOnce());
    expect(attempts).toEqual([{ branch: "develop" }, { branch: "develop", confirmed_path: "/repo" }]);
  }
});
