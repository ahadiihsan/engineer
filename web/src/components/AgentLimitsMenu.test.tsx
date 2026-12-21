import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentLimit } from "../types";
import { AgentLimitsMenu } from "./AgentLimitsMenu";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["sidebar", "topbar"] as const)("shows each Command Code quota window in the %s", async (layout) => {
  // React Aria uses CSS.escape when opening the popover. JSDOM omits it.
  vi.stubGlobal("CSS", { escape: (value: string) => value });

  const limits: AgentLimit[] = [{
    id: "commandcode",
    label: "Command Code",
    status: "ok",
    available: true,
    enabled: true,
    plan: null,
    note: null,
    windows: [
      { label: "Session (5h)", used_percent: 25, remaining_percent: 75, resets_at: null },
      { label: "Weekly (7d)", used_percent: 65, remaining_percent: 35, resets_at: null },
      { label: "Monthly", used_percent: 90, remaining_percent: 10, resets_at: null },
    ],
  }];

  render(
    <AgentLimitsMenu
      limits={limits}
      loading={false}
      onRefresh={() => {}}
      layout={layout}
      sidebarCollapsed={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Agent remaining usage limits/ }));

  const dialog = await screen.findByRole("dialog", { name: "Agent Limits" });
  const meters = within(dialog).getAllByRole("meter");
  expect(meters).toHaveLength(3);
  limits[0].windows.forEach((window, index) => {
    expect(within(meters[index]).getByText(window.label)).toBeTruthy();
    expect(meters[index].getAttribute("aria-valuenow")).toBe(String(window.remaining_percent));
  });
});
