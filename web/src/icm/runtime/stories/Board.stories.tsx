import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { BoardColumn } from "../board/BoardColumn";
import { getPrimaryActiveNode, latestExecMap } from "../board/model";
import { NewWorkItemMenu } from "../board/NewWorkItemMenu";
import { TaskGroup } from "../board/TaskGroup";
import { WorkItemCard } from "../board/WorkItemCard";
import { StageTimelineRail } from "../detail/StageRail";
import type { BoardWorkItemEntry } from "../../types";
import { ENTRIES, STAGE_NODES } from "./sampleBoard";

const meta: Meta = { title: "ICM/Board" };
export default meta;
type Story = StoryObj;

const nothing = () => {};

function Card({ entry }: { entry: BoardWorkItemEntry }) {
  return <WorkItemCard entry={entry} activeNode={getPrimaryActiveNode(entry, entry.workflow)} onOpen={nothing} />;
}

/** Every state a work item can be in. Only what needs the reader is filled. */
export const Cards: Story = {
  render: () => (
    <div className="grid w-full max-w-4xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Object.values(ENTRIES).map((entry) => (
        <Card key={entry.work_item.id} entry={entry} />
      ))}
    </div>
  ),
};

export const TasksUnderTheirWorkItem: Story = {
  render: () => (
    <div className="w-72">
      <TaskGroup
        entry={ENTRIES.running}
        workspaceId="board-demo"
        tasks={ENTRIES.running.tasks}
        showsWorkspace={false}
        hasHeading
        onOpenItem={nothing}
        onOpenTask={nothing}
      />
    </div>
  ),
};

const WAITING = { ...ENTRIES.running, waiting: [{ node_id: "backend_dev", task_id: "T-102" }] };

/** Below the card of its work item a list needs no heading. An agent that waits stands out on both. */
export const TasksUnderACard: Story = {
  render: () => (
    <div className="flex w-72 flex-col gap-1.5">
      <Card entry={WAITING} />
      <TaskGroup
        entry={WAITING}
        workspaceId="board-demo"
        tasks={WAITING.tasks}
        showsWorkspace={false}
        hasHeading={false}
        onOpenItem={nothing}
        onOpenTask={nothing}
      />
    </div>
  ),
};

export const Columns: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="flex h-[640px] gap-3 overflow-x-auto bg-surface p-4">
      <BoardColumn index={0} name="Planning" mark="idle" count={3}>
        <Card entry={ENTRIES.notStarted} />
        <Card entry={ENTRIES.ready} />
        <Card entry={ENTRIES.needsApproval} />
      </BoardColumn>
      <BoardColumn index={1} name="Execution" mark="started" count={5}>
        <Card entry={ENTRIES.blocked} />
        <TaskGroup
          entry={ENTRIES.running}
          workspaceId="board-demo"
          tasks={ENTRIES.running.tasks}
          showsWorkspace={false}
          hasHeading
          onOpenItem={nothing}
          onOpenTask={nothing}
        />
      </BoardColumn>
      <BoardColumn index={2} name="QA & Sign-off" mark="done" count={0}>
        {null}
      </BoardColumn>
    </div>
  ),
};

export const NewWorkItem: Story = {
  render: () => <NewWorkItemMenu workspaceIds={["board-demo", "billing-api"]} onWriteOne={nothing} onAskAgent={nothing} />,
};

function Rail({ entry, isCollapsed = false }: { entry: BoardWorkItemEntry; isCollapsed?: boolean }) {
  const [selected, setSelected] = useState("node:backend_dev");
  const [collapsed, setCollapsed] = useState(isCollapsed);
  return (
    <div className="flex h-[520px] overflow-hidden rounded-panel border border-line bg-surface">
      <StageTimelineRail
        stageNodes={STAGE_NODES}
        executions={entry.run ? latestExecMap(entry.run) : new Map()}
        selectedKey={selected}
        taskCount={entry.tasks.length}
        started={Boolean(entry.run)}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((was) => !was)}
        onSelect={setSelected}
      />
    </div>
  );
}

/** The steps of one work item: done is filled, the step in hand has a ring, a failed one is red. */
export const Steps: Story = {
  render: () => (
    <div className="flex flex-wrap gap-4">
      <Rail entry={ENTRIES.running} />
      <Rail entry={ENTRIES.blocked} />
      <Rail entry={ENTRIES.needsApproval} />
      <Rail entry={ENTRIES.completed} isCollapsed />
    </div>
  ),
};
