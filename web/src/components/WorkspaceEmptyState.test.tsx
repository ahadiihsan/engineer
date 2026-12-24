// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddWorkspaceModal } from "./WorkspaceEmptyState";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("checks GitHub access, suggests a destination and respects a custom checkout path", async () => {
  vi.stubGlobal("CSS", { escape: String });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const created = vi.fn();
  const request = vi.fn(async (url: string, options: RequestInit) => {
    if (url === "/api/github/check-repository") {
      const { repo } = JSON.parse(String(options.body));
      return repo.includes("missing")
        ? Response.json({ error: "Access denied" }, { status: 400 })
        : Response.json({ name: "example", branch: "develop" });
    }
    if (url === "/api/pick-folder") return Response.json("/projects");
    return Response.json({ id: "renamed", is_repo: true });
  });
  vi.stubGlobal("fetch", request);
  render(<AddWorkspaceModal isOpen onOpenChange={() => {}} onCreated={created} />);
  expect(screen.queryByLabelText(/GitHub repository URL/)).toBeNull();
  expect(screen.queryByText("New folder")).toBeNull();
  const local = screen.getByRole("tab", { name: "Local" });
  const github = screen.getByRole("tab", { name: "GitHub" });
  expect(local.getAttribute("aria-selected")).toBe("true");
  fireEvent.change(screen.getByLabelText(/Workspace name/), { target: { value: "local draft" } });
  fireEvent.click(github);
  const url = screen.getByLabelText(/GitHub repository URL/);
  fireEvent.change(url, { target: { value: "https://github.com/org/missing" } });
  expect(await screen.findByText("Access denied")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Clone and add" }).hasAttribute("disabled")).toBe(true);
  const repo = "git@github.com:org/example.git";
  fireEvent.change(url, { target: { value: repo } });
  await screen.findByDisplayValue("~/.engineer/repos/example");
  fireEvent.change(screen.getByDisplayValue("example"), { target: { value: "renamed" } });
  expect(screen.getByDisplayValue("~/.engineer/repos/renamed")).toBeTruthy();
  fireEvent.click(screen.getByText("Browse…"));
  const path = await screen.findByDisplayValue("/projects/renamed");
  fireEvent.change(path, { target: { value: "/projects/custom" } });
  fireEvent.click(local);
  expect(screen.getByDisplayValue("local draft")).toBeTruthy();
  expect(screen.queryByLabelText(/GitHub repository URL/)).toBeNull();
  fireEvent.click(github);
  expect(screen.getByDisplayValue("/projects/custom")).toBeTruthy();
  fireEvent.click(screen.getByText("Clone and add"));
  await waitFor(() => expect(created).toHaveBeenCalledWith("renamed"));
  const submit = request.mock.calls.find(([url]) => url === "/api/workspaces");
  expect(JSON.parse(String(submit?.[1].body))).toEqual({
    id: "renamed", target_path: "/projects/custom", source: { kind: "github", repo },
  });
});
