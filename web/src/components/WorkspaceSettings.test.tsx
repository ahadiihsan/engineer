// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceSummary } from "../types";
import { WorkspaceSettingsPanel } from "./WorkspaceSettings";

let saved: { dev_execution: unknown }[];

beforeEach(() => {
  saved = [];
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") saved.push(JSON.parse(String(init.body)));
    return Response.json([]);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks for a passing check only after the switch is turned on", async () => {
  const workspace = {
    id: "demo", artifacts_dir: "/tmp/demo", active: true, targets: [], github_projects: [],
    dev_execution: {
      default_agent: { agent: "claude", model: null, thinking_level: null },
      max_parallel_tasks: 2, merge_strategy: "squash", require_passing_check: false,
    },
  } as WorkspaceSummary;
  render(<WorkspaceSettingsPanel workspace={workspace} onChanged={async () => {}} onClose={() => {}} />);
  const option = screen.getByRole<HTMLInputElement>("switch", { name: "Require a passing check before integrating" });
  expect(option.checked).toBe(false);
  fireEvent.click(option);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0].dev_execution).toMatchObject({ merge_strategy: "squash", require_passing_check: true });
});
