import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PullRequest, WorkspaceSummary } from "../types";
import { WorkspaceChatView } from "./WorkspaceChatView";

vi.mock("./TerminalPane", () => ({ TerminalPane: () => <div>terminal pane</div> }));

const workspaces: WorkspaceSummary[] = [
  { id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] },
];

const pullRequest: PullRequest = {
  repo: "acme/app",
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  title: "Add login",
  state: "open",
  conflict: false,
  head_branch: "feat/login",
  base_branch: "main",
  author: "octocat",
  check_status: "success",
};

let pullRequests: PullRequest[];

beforeEach(() => {
  pullRequests = [pullRequest];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces/alpha/pull-requests") {
        return Response.json({
          branches: [{ repo: "acme/app", branch: "feat/login" }],
          pull_requests: pullRequests,
          errors: [],
        });
      }
      if (url.includes("/pull-requests/")) return Response.json({ error: "offline" }, { status: 502 });
      return Response.json([]);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderView() {
  render(
    <WorkspaceChatView
      isVisible
      workspaces={workspaces}
      activeWorkspace="alpha"
      defaultRunner="claude"
      onWorkspacesChanged={async () => {}}
    />,
  );
}

it("shows every current pull request with its number and state", async () => {
  pullRequests = [pullRequest, { ...pullRequest, number: 5, state: "draft", conflict: true, check_status: null }];
  renderView();
  const button = await screen.findByRole("button", {
    name: "Pull request #7: open, checks passing; Pull request #5: draft, merge conflicts",
  });
  expect(button.textContent).toBe("#7#5");
  expect(button.querySelector(".text-notification-success-foreground")?.textContent).toBe("#7");
  expect(button.querySelector(".text-status-rose-text")?.textContent).toBe("#5");
});

it("hides the pull request button when the branch has no pull request", async () => {
  pullRequests = [];
  renderView();
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/workspaces/alpha/pull-requests", expect.anything()));
  await act(async () => {});
  expect(screen.queryByRole("button", { name: /pull request/i })).toBeNull();
  expect(screen.getByRole("button", { name: "Open terminal panel" })).toBeTruthy();
});

it("toggles the pull request and terminal panels independently from the header", async () => {
  renderView();
  const status = "Pull request #7: open, checks passing";

  fireEvent.click(await screen.findByRole("button", { name: status }));
  expect((await screen.findByRole("alert")).textContent).toBe("offline");
  expect(screen.queryByText("terminal pane")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open terminal panel" }));
  expect(screen.getByText("terminal pane")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Hide terminal panel" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: status }));
  expect(screen.getAllByRole("tab", { name: /Pull request/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Hide pull request panel" }));
  expect(screen.queryByRole("tab", { name: /Pull request/ })).toBeNull();
});
