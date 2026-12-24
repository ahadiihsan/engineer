import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { latestExecMap } from "../board/model";
import { ENTRIES, STAGE_NODES, sampleRun } from "../stories/sampleBoard";
import { StageTimelineRail } from "./StageRail";

afterEach(cleanup);

function renderRail(run = ENTRIES.running.run!, props: { collapsed?: boolean; onSelect?: (key: string) => void } = {}) {
  return render(
    <StageTimelineRail
      stageNodes={STAGE_NODES}
      executions={latestExecMap(run)}
      selectedKey="node:backend_dev"
      taskCount={4}
      started
      collapsed={props.collapsed ?? false}
      onToggleCollapse={() => {}}
      onSelect={props.onSelect ?? (() => {})}
    />,
  );
}

describe("StageTimelineRail", () => {
  test("marks the open step and counts the steps that are done", () => {
    renderRail();
    expect(screen.getByRole("button", { name: /Backend dev/ }).getAttribute("aria-current")).toBe("step");
    const meter = screen.getByRole("meter", { name: "Steps done" });
    expect(meter.getAttribute("aria-valuenow")).toBe("1");
    expect(meter.getAttribute("aria-valuemax")).toBe("4");
  });

  test("says a step's state in words, since its mark is only a picture", () => {
    renderRail();
    expect(screen.getByRole("button", { name: /Planning.*Completed/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Backend dev.*Running/i })).toBeTruthy();
  });

  test("opens a step that has been reached, and not one that is still ahead", () => {
    const onSelect = vi.fn();
    renderRail(undefined, { onSelect });

    fireEvent.click(screen.getByRole("button", { name: /Frontend dev/ }));
    expect(onSelect).toHaveBeenCalledWith("node:frontend_dev");

    const ahead = screen.getByRole("button", { name: /QA review/ });
    expect(ahead.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(ahead);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  test("keeps every step named when only the marks are shown", () => {
    renderRail(sampleRun("wi-1", { planning: "ready" }), { collapsed: true });
    // A step still ahead keeps its name and can take focus, so its tooltip can open.
    const ahead = screen.getByRole("button", { name: "QA review (Pending)" });
    expect(ahead.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Tasks (4)" })).toBeTruthy();
  });

  test("leaves out the names toggle where there is no room for names", () => {
    render(
      <StageTimelineRail
        stageNodes={STAGE_NODES}
        executions={new Map()}
        selectedKey="overview"
        taskCount={0}
        started={false}
        collapsed
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /step names/ })).toBeNull();
  });
});
