// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunDetailDto, TrunkCheck, TrunkState } from "../../types";
import { TrunkIntegration } from "../step/TrunkIntegration";
import type { Step } from "../step/useStep";
import { TrunkList } from "./TrunkList";
import type { PanelAction } from "./taskPatch";

let posted: string[];

beforeEach(() => {
  posted = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posted.push(url);
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const action: PanelAction = {
  busy: false,
  error: null,
  perform: async (work) => {
    await work();
    return true;
  },
  reload: async () => true,
};

function runWith(check: TrunkCheck, { isRequired = false, ...trunk }: Partial<TrunkState> & { isRequired?: boolean } = {}) {
  const app: TrunkState = {
    repo: "app", base_branch: "main", trunk_branch: "icm/run-1/trunk", merged_tasks: ["t-1"], integrated: false,
    verification: { commit: "abc", outcome: "failed", exit_code: 1, output: "2 tests failed", checked_at: "2026-12-25T00:00:00Z" },
    ...trunk,
  };
  return {
    id: "run-1", work_item_id: "wi-1",
    execution_state: { active: false, tasks: {}, trunks: { app } },
    trunk_checks: { app: check },
    requires_passing_check: isRequired,
  } as unknown as RunDetailDto;
}

const PLACES = {
  "the task panel": (run: RunDetailDto) => <TrunkList workspaceId="demo" run={run} actors={[]} action={action} />,
  "the Delivery step": (run: RunDetailDto) =>
    <TrunkIntegration step={{ workspaceId: "demo", run, actors: [], action } as unknown as Step} />,
};
const isDisabled = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name }).disabled;
const runCheck = () => screen.queryByRole("button", { name: "Run check" });

describe.each(Object.entries(PLACES))("in %s", (_place, show) => {
  it.each<[TrunkCheck, string, boolean]>([
    ["passed", "Check passed", true],
    ["failed", "Check failed", true],
    ["outdated", "Check outdated", true],
    ["not_checked", "Not checked", true],
    ["running", "Checking…", false],
    ["no_command", "No check command", false],
  ])("a check that is %s is said, and never blocks by itself", (check, label, canRun) => {
    render(show(runWith(check)));
    expect(screen.queryByText(label)).not.toBeNull();
    expect(runCheck() !== null).toBe(canRun || check === "running");
    expect(runCheck()?.getAttribute("data-pending") ?? null).toBe(check === "running" ? "true" : null);
    expect(isDisabled("Integrate")).toBe(false);
    expect(isDisabled("Record pull request")).toBe(false);
    expect(screen.queryByText("2 tests failed") !== null).toBe(check === "failed");
    expect(screen.queryByText(/has no check command/) !== null).toBe(check === "no_command");
  });

  it.each<[TrunkCheck, RegExp]>([
    ["failed", /has to pass/],
    ["outdated", /changed since the check/],
    ["not_checked", /Run the check before/],
    ["running", /Wait for the check/],
    ["no_command", /asks for a passing check/],
  ])("a check that is %s blocks where a passing one is required", (check, why) => {
    render(show(runWith(check, { isRequired: true })));
    const advice = screen.getByText(why);
    expect(screen.getByRole("button", { name: "Integrate" }).getAttribute("aria-describedby")).toBe(advice.id);
    expect(isDisabled("Integrate")).toBe(true);
    expect(isDisabled("Record pull request")).toBe(true);
  });

  it("a passed check lets the code through where one is required", () => {
    render(show(runWith("passed", { isRequired: true })));
    expect(isDisabled("Integrate")).toBe(false);
  });

  it("makes what comes next stand out once the run is over", () => {
    const over = (check: TrunkCheck) => ({ ...runWith(check, { isRequired: true }), status: "completed" }) as RunDetailDto;
    const look = (name: string) => screen.getByRole("button", { name }).className;
    const { unmount } = render(show(over("outdated")));
    expect(look("Run check")).not.toBe(look("Record pull request"));
    expect(look("Integrate")).toBe(look("Record pull request"));
    unmount();
    render(show(over("passed")));
    expect(look("Integrate")).not.toBe(look("Record pull request"));
    expect(look("Run check")).toBe(look("Record pull request"));
  });

  it("starts the check of the repository", async () => {
    render(show(runWith("not_checked")));
    fireEvent.click(runCheck()!);
    await waitFor(() => expect(posted).toEqual(["/api/icm/workspaces/demo/runs/run-1/trunks/app/check?work_item_id=wi-1"]));
  });

  it("says nothing about checks after the code was integrated, or before there is any", () => {
    const { unmount } = render(show(runWith("no_command", { integrated: true })));
    expect(screen.queryByText(/check command/)).toBeNull();
    unmount();
    const later = render(show(runWith("outdated", { integrated: true, isRequired: true })));
    expect(isDisabled("Record pull request")).toBe(false);
    later.unmount();
    render(show(runWith("not_checked", { merged_tasks: [] })));
    expect(runCheck()).toBeNull();
  });
});
