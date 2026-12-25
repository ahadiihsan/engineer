// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PendingApproval } from "../types";
import { PermissionCard } from "./PermissionCard";

afterEach(cleanup);

const ask = (tool_name: string, input: unknown): PendingApproval =>
  ({ request_id: "r1", kind: "permission", tool_name, summary: "s", input, questions: [] });
const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

it("says what is asked for, with the exact request at hand", () => {
  const onAnswer = vi.fn();
  render(<PermissionCard approval={ask("mcp__engineer__icm_submit_artifact", { path: "plan.md", content: "# Plan" })} runner="claude" onAnswer={onAnswer} />);
  expect(screen.getByRole("group", { name: "Save plan.md" })).toBeTruthy();
  expect(screen.getByText("# Plan")).toBeTruthy();
  // The tool's own name and everything it was given stay visible to whoever wants to check.
  expect(screen.getByText("mcp__engineer__icm_submit_artifact")).toBeTruthy();
  expect(screen.getByText(/"path": "plan.md"/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(onAnswer.mock.calls).toEqual([["r1", "allow_once"], ["r1", "deny"]]);
});

it("never leaves out a part of a command", () => {
  render(<PermissionCard approval={ask("Bash", { command: lines(60) })} runner="claude" onAnswer={() => {}} />);
  expect(screen.getByRole("listitem").textContent).toContain("line 60");
  expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
});

it("shortens a long document, says so, and shows all of it on demand", () => {
  render(<PermissionCard approval={ask("mcp__engineer__icm_submit_artifact", { path: "a.md", content: lines(60) })} runner="claude" onAnswer={() => {}} />);
  expect(screen.getByRole("listitem").textContent).not.toContain("line 60");
  fireEvent.click(screen.getByRole("button", { name: "Show all 60 lines" }));
  expect(screen.getByRole("listitem").textContent).toContain("line 60");
});
