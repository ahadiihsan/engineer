// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceFilesView } from "./WorkspaceFilesView";
import type { WorkspaceSummary } from "../types";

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const workspaces: WorkspaceSummary[] = [
  { id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] },
  { id: "beta", artifacts_dir: "/tmp/beta", active: false, targets: [], github_projects: [] },
];

it("ignores late workspace file and context responses after switching workspaces", async () => {
  const alphaFiles = deferred<Response>();
  const alphaContext = deferred<Response>();

  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces/alpha/files") return alphaFiles.promise;
      if (url === "/api/workspaces/alpha/context-resources") return alphaContext.promise;
      if (url === "/api/workspaces/beta/files") {
        return Promise.resolve(
          Response.json({
            workspace: "beta",
            artifacts_dir: "/tmp/beta",
            total_size: 10,
            files: [
              {
                work_item_id: "__workspace__",
                work_item_title: "Workspace",
                filename: "beta-only.md",
                relative_path: "beta-only.md",
                size: 10,
                mime_type: "text/markdown",
                is_image: false,
                archived: false,
                url: "/api/workspaces/beta/files/beta-only.md",
              },
            ],
          }),
        );
      }
      if (url === "/api/workspaces/beta/context-resources") {
        return Promise.resolve(
          Response.json({
            workspace: "beta",
            entries: [],
            counts: { total: 0, synced: 0, unindexed: 0, stale: 0, missing: 0, error: 0 },
            embedding_configured: false,
          }),
        );
      }
      return Promise.resolve(Response.json({ roots: [], entries: [] }));
    }),
  );

  const { rerender } = render(
    <WorkspaceFilesView
      workspaces={workspaces}
      initialWorkspace="alpha"
      onSelectWorkItem={() => {}}
      onBack={() => {}}
    />,
  );

  rerender(
    <WorkspaceFilesView
      workspaces={workspaces}
      initialWorkspace="beta"
      onSelectWorkItem={() => {}}
      onBack={() => {}}
    />,
  );

  await screen.findByText("beta-only.md");
  expect(screen.getByRole("heading", { name: /beta files/ })).toBeTruthy();

  await act(async () => {
    alphaFiles.resolve(
      Response.json({
        workspace: "alpha",
        artifacts_dir: "/tmp/alpha",
        total_size: 20,
        files: [
          {
            work_item_id: "__workspace__",
            work_item_title: "Workspace",
            filename: "alpha-stale.md",
            relative_path: "alpha-stale.md",
            size: 20,
            mime_type: "text/markdown",
            is_image: false,
            archived: false,
            url: "/api/workspaces/alpha/files/alpha-stale.md",
          },
        ],
      }),
    );
    alphaContext.resolve(
      Response.json({
        workspace: "alpha",
        entries: [],
        counts: { total: 5, synced: 5, unindexed: 0, stale: 0, missing: 0, error: 0 },
        embedding_configured: false,
      }),
    );
    await Promise.resolve();
  });

  await waitFor(() => expect(screen.getByText("beta-only.md")).toBeTruthy());
  expect(screen.queryByText("alpha-stale.md")).toBeNull();
});
