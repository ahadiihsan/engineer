// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubBrowser } from "../testing/chatSocket";
import { RunnersContext } from "../utils/runners";
import { AgentPickDialog } from "./AgentPickDialog";

beforeEach(stubBrowser);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(runners: string[]) {
  const onPick = vi.fn();
  render(
    <RunnersContext value={runners}>
      <AgentPickDialog purpose="general" workspace="demo" defaultRunner="codex" onClose={() => {}} onPick={onPick} />
    </RunnersContext>,
  );
  return onPick;
}

it("offers only the agents that are turned on", () => {
  const onPick = show(["codex", "agy"]);
  expect(screen.queryByRole("button", { name: "Claude" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
  expect(onPick).toHaveBeenCalledWith("agy");
});

it("says what to do when no agent is turned on", () => {
  show([]);
  expect(screen.queryByText("No agent is ready to use. Install one or turn it on in the settings.")).not.toBeNull();
});
