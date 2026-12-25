import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PullRequest, PullRequestDetail, WorkspacePullRequests } from "../types";
import type { PullRequestsState } from "../utils/usePullRequests";
import { PullRequestPane } from "./PullRequestPane";

const summary: PullRequest = {
  repo: "acme/app",
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  title: "Add login",
  state: "open",
  conflict: false,
  head_branch: "feat/login",
  base_branch: "main",
  author: "octocat",
  check_status: "failure",
};

const detail: PullRequestDetail = {
  ...summary,
  body: "Adds a **login** form",
  created_at: "2026-12-01T00:00:00Z",
  merged_at: null,
  closed_at: null,
  merged_by: null,
  review_decision: "changes_requested",
  labels: ["feature"],
  additions: 5001,
  deletions: 1,
  commits: {
    items: [
      {
        sha: "abcdef123",
        short_sha: "abcdef1",
        headline: "Add login form",
        author: "octocat",
        committed_at: "2026-12-01T00:00:00Z",
        url: "https://github.com/acme/app/commit/abcdef123",
      },
    ],
    omitted: 4,
  },
  checks: { items: [{ name: "Build", state: "failure", url: null }], omitted: 0 },
  conversation: {
    items: [
      {
        author: "reviewer",
        body: "Please fix",
        created_at: "2026-12-02T00:00:00Z",
        url: "https://github.com/acme/app/pull/7#review-1",
        review_state: "changes_requested",
        inline_comments: {
          items: [{ path: "src/login.ts", line: 3, body: "Typo here", url: "https://github.com/c/1" }],
          omitted: 0,
        },
      },
    ],
    omitted: 0,
  },
  files: {
    items: [
      {
        path: "src/login.ts",
        previous_path: "src/signin.ts",
        status: "renamed",
        additions: 1,
        deletions: 1,
        hunks: [
          {
            header: "@@ -1 +1 @@",
            lines: ["-beforeline", "\\ No newline at end of file", "+afterline"],
          },
        ],
      },
      {
        path: "package-lock.json",
        previous_path: null,
        status: "modified",
        additions: 5000,
        deletions: 0,
        hunks: [{ header: "@@ -1 +1 @@", lines: ["+lockline"] }],
      },
    ],
    omitted: 0,
  },
};

function state(data: Partial<WorkspacePullRequests> | null, overrides: Partial<PullRequestsState> = {}): PullRequestsState {
  return {
    data: data && { branches: [], pull_requests: [], errors: [], ...data },
    loading: false,
    error: "",
    version: 1,
    refresh: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows conversation, commits, checks and changed files for the pull request", async () => {
  const fetchMock = vi.fn(async (_url: string) => Response.json(detail));
  vi.stubGlobal("fetch", fetchMock);
  const { container } = render(
    <PullRequestPane workspace="my ws" pullRequests={state({ pull_requests: [summary] })} active />,
  );

  await screen.findByText("Add login");
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/workspaces/my%20ws/pull-requests/acme/app/7",
  ]);
  expect(screen.getByText("Changes requested")).toBeTruthy();
  expect(await screen.findByText("Please fix")).toBeTruthy();
  expect(screen.getByText("src/login.ts:3")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /Commits/ }));
  expect(screen.getByText("Add login form")).toBeTruthy();
  expect(screen.getByText(/4 more earlier commits not shown/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /Checks/ }));
  expect(screen.getByText("Failed")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /Files changed/ }));
  expect(screen.getByText("src/signin.ts → src/login.ts")).toBeTruthy();
  expect(container.textContent).toContain("afterline");
  expect(container.textContent).not.toContain("lockline");
  fireEvent.click(screen.getByRole("button", { name: "Expand package-lock.json" }));
  expect(container.textContent).toContain("lockline");

  const buttons = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(buttons).toEqual([
    "Refresh pull request",
    "Collapse src/login.ts",
    "Collapse package-lock.json",
  ]);
});

it("loads details only while active and again after a refresh", async () => {
  const fetchMock = vi.fn(async () => Response.json(detail));
  vi.stubGlobal("fetch", fetchMock);
  const data = { pull_requests: [summary] };
  const { rerender } = render(<PullRequestPane workspace="a" pullRequests={state(data)} active={false} />);
  expect(fetchMock).not.toHaveBeenCalled();

  rerender(<PullRequestPane workspace="a" pullRequests={state(data)} active />);
  await screen.findByText("Add login");
  rerender(<PullRequestPane workspace="a" pullRequests={state(data)} active={false} />);
  rerender(<PullRequestPane workspace="a" pullRequests={state(data)} active />);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  rerender(<PullRequestPane workspace="a" pullRequests={state(data, { version: 2 })} active />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
});

it("explains a missing pull request, a missing repository and a failed lookup", () => {
  const { rerender } = render(
    <PullRequestPane
      workspace="a"
      pullRequests={state({ branches: [{ repo: "acme/app", branch: "feat/x" }] })}
      active
    />,
  );
  expect(screen.getByText("No pull request yet")).toBeTruthy();
  expect(screen.getByText("acme/app: feat/x")).toBeTruthy();

  rerender(<PullRequestPane workspace="a" pullRequests={state({})} active />);
  expect(screen.getByText("No GitHub repository")).toBeTruthy();

  rerender(
    <PullRequestPane
      workspace="a"
      pullRequests={state({ branches: [{ repo: "acme/app", branch: "x" }], errors: ["acme/app: not logged in"] })}
      active
    />,
  );
  expect(screen.getByRole("alert").textContent).toBe("acme/app: not logged in");
  expect(screen.queryByText("No pull request yet")).toBeNull();
});
