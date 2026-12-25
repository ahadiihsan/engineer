import type { Meta, StoryObj } from "@storybook/react-vite";
import { IndexNotice, RemoveNotice, UploadedNotice } from "../context/ContextNotices";
import { ResourceTable } from "../context/ResourceTable";
import { VectorLog } from "../context/VectorLog";
import { CONTEXT, RESOURCES } from "./sampleWorkspace";

const meta: Meta = { title: "Workspaces/Context resources" };
export default meta;
type Story = StoryObj;

const nothing = () => {};

export const Table: Story = { render: () => <ResourceTable resources={RESOURCES} canSyncNow onSync={nothing} onRemove={nothing} /> };
export const EmptyTable: Story = { render: () => <ResourceTable resources={[]} canSyncNow onSync={nothing} onRemove={nothing} /> };
export const Log: Story = { render: () => <div className="w-80"><VectorLog {...CONTEXT} /></div> };

/** One line for each thing that needs an answer. */
export const Notices: Story = {
  render: () => (
    <div className="flex max-w-3xl flex-col gap-4">
      <IndexNotice context={{ ...CONTEXT, embedding_ready: false }} isSyncing={false} onOpenSettings={nothing} onRebuild={nothing} />
      <IndexNotice
        context={{ ...CONTEXT, model_mismatch: true, active_model: { ...CONTEXT.active_model, model: "nomic-embed-text" } }}
        isSyncing={false}
        onOpenSettings={nothing}
        onRebuild={nothing}
      />
      <UploadedNotice count={2} canSync onSync={nothing} onLater={nothing} />
      <RemoveNotice resource={RESOURCES[1]} isPending={false} onCancel={nothing} onConfirm={nothing} />
      <RemoveNotice resource={RESOURCES[2]} isPending={false} onCancel={nothing} onConfirm={nothing} />
    </div>
  ),
};
