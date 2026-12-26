import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RiSparklingLine } from "@remixicon/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DashboardView } from "../components/DashboardView";
import type { AgentSetting, DashboardSummary, WorkspaceMetrics } from "../types";
import { DASH_COUNT, litDashes, Meter } from "./Meter";
import { StatCards } from "./StatCards";

afterEach(cleanup);

describe("Meter", () => {
  test("says what it measures and how much of the range is used", () => {
    render(<Meter label="Done" value={3} maxValue={8} valueText="3 / 8" />);

    const meter = screen.getByRole("meter", { name: "Done" });

    expect(meter.getAttribute("aria-valuenow")).toBe("3");
    expect(meter.getAttribute("aria-valuemax")).toBe("8");
    expect(meter.getAttribute("aria-valuetext")).toBe("3 / 8");
    expect(screen.getByText("3 / 8")).toBeTruthy();
  });

  test("keeps its name for screen readers when the label is not shown", () => {
    render(<Meter label="Claude token usage" isLabelHidden value={40} valueText="40 tokens" />);

    expect(screen.getByRole("meter", { name: "Claude token usage" })).toBeTruthy();
    expect(screen.queryByText("Claude token usage")).toBeNull();
  });

  test("draws the dashes variant as a fixed row of segments", () => {
    const { container } = render(<Meter label="Blocked" variant="dashes" tone="fail" value={1} maxValue={2} valueText="1" />);

    const segments = container.querySelectorAll("[aria-hidden] > span");

    expect(segments).toHaveLength(DASH_COUNT);
    expect(Array.from(segments).filter((segment) => segment.className.includes("bg-fail"))).toHaveLength(DASH_COUNT / 2);
  });
});

describe("litDashes", () => {
  test("lights nothing for an empty meter", () => {
    expect(litDashes(0)).toBe(0);
  });

  test("lights one segment for any level above zero", () => {
    expect(litDashes(0.5)).toBe(1);
  });

  test("lights the last segment only when the meter is full", () => {
    expect(litDashes(99.9)).toBe(DASH_COUNT - 1);
    expect(litDashes(100)).toBe(DASH_COUNT);
  });
});

describe("StatCards", () => {
  test("shows each number with its label, reading and note", () => {
    render(
      <StatCards
        stats={[
          { icon: RiSparklingLine, label: "Active work items", value: "12", delta: "8F · 4I", note: "2 drafts", hint: "What is counted" },
          { label: "Gate attention", value: "3", delta: "Action", deltaTone: "strong" },
        ]}
      />,
    );

    const first = screen.getByRole("heading", { name: "Active work items" }).closest("section");
    expect(first).not.toBeNull();
    expect(within(first as HTMLElement).getByText("12")).toBeTruthy();
    expect(within(first as HTMLElement).getByText("8F · 4I")).toBeTruthy();
    expect(within(first as HTMLElement).getByText("2 drafts")).toBeTruthy();
    expect(within(first as HTMLElement).getByRole("button", { name: "What is counted" })).toBeTruthy();
    expect(screen.getByText("Action")).toBeTruthy();
  });
});

const WORKSPACE: WorkspaceMetrics = {
  id: "alpha",
  active: true,
  targets_count: 2,
  missing_targets_count: 0,
  work_items_total: 4,
  drafts_count: 1,
  archived_count: 0,
  awaiting_approval_count: 1,
  rewind_required_count: 0,
  tickets_total: 8,
  tickets_done: 2,
  tickets_in_progress: 3,
  tickets_awaiting_review: 1,
  tickets_blocked: 1,
  sessions_total: 5,
  sessions_running: 1,
  files_changed: 7,
  additions: 120,
  deletions: 30,
};

const DASHBOARD: DashboardSummary = {
  workspaces: [WORKSPACE],
  runners: [{ runner: "claude", total_sessions: 5, running_sessions: 1, chat_sessions: 3, terminal_sessions: 2 }],
  recent_sessions: [],
  ai_usage: {
    totals: {
      input_tokens: 900,
      output_tokens: 300,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      total_tokens: 1200,
      estimated_cost_usd: 0.5,
      total_sessions: 5,
      total_messages: 40,
      total_tool_calls: 12,
      has_estimated_sessions: false,
    },
    daily: [{ date: "2026-12-24", sessions: 2, tokens: 1200, cost_usd: 0.5 }],
    by_runner: [],
    top_sessions: [],
  },
  features_count: 3,
  issues_count: 1,
  delivered_count: 0,
  tickets_running: 1,
  tickets_merged: 2,
  stage_counts: { dev: 4 },
  attention_queue: [
    { key: "g1", kind: "gate", title: "Approve the spec", subtitle: "alpha · spec", badge: "Gate", workspace: "alpha", item_id: "F-1" },
  ],
};

describe("DashboardView", () => {
  const renderDashboard = (dashboard: DashboardSummary | null, agentSettings: AgentSetting[] | null = null) => {
    const onSelectWorkItem = vi.fn();
    const onToggleWorkspace = vi.fn();
    render(
      <DashboardView
        selectedWorkspaces={[]}
        workspaces={[]}
        agentSettings={agentSettings}
        dashboard={dashboard}
        onSelectWorkItem={onSelectWorkItem}
        onToggleWorkspace={onToggleWorkspace}
      />,
    );
    return { onSelectWorkItem, onToggleWorkspace };
  };

  test("does not call an agent ready that ecplane can no longer start", () => {
    const old = { runner: "deepseek", total_sessions: 2, running_sessions: 0, chat_sessions: 0, terminal_sessions: 2 };
    renderDashboard({ ...DASHBOARD, runners: [old] }, []);
    expect(screen.getByText("DeepSeek")).toBeTruthy();
    expect(screen.getByText("0 ready")).toBeTruthy();
  });

  test("says what is missing before any data has arrived", () => {
    renderDashboard(null);

    expect(screen.getByText("No Engineer agent sessions recorded yet.")).toBeTruthy();
    expect(screen.getByText("All gates and execution queues are clear.")).toBeTruthy();
    expect(screen.getByText("No registered workspaces.")).toBeTruthy();
  });

  test("sums the workspaces into the numbers at the top", () => {
    renderDashboard(DASHBOARD);

    const tickets = screen.getByRole("heading", { name: "Ticket completion" }).closest("section") as HTMLElement;
    const gates = screen.getByRole("heading", { name: "Gate attention" }).closest("section") as HTMLElement;

    expect(within(tickets).getByText("25%")).toBeTruthy();
    expect(within(tickets).getByText("2/8")).toBeTruthy();
    expect(within(gates).getByText("2")).toBeTruthy();
    expect(within(gates).getByText("Action")).toBeTruthy();
  });

  test("reports ticket progress as meters", () => {
    renderDashboard(DASHBOARD);

    const done = screen.getByRole("meter", { name: "Done" });

    expect(done.getAttribute("aria-valuenow")).toBe("2");
    expect(done.getAttribute("aria-valuemax")).toBe("8");
    expect(screen.getByRole("meter", { name: "Claude token usage" })).toBeTruthy();
  });

  test("opens the work item of an entry in the attention queue", () => {
    const { onSelectWorkItem } = renderDashboard(DASHBOARD);

    fireEvent.click(screen.getByRole("button", { name: /Approve the spec/ }));

    expect(onSelectWorkItem).toHaveBeenCalledWith("F-1", "alpha");
  });
});
