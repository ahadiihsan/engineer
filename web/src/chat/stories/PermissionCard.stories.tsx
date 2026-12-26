import type { Meta, StoryObj } from "@storybook/react-vite";
import type { PendingApproval } from "../../types";
import { PermissionCard } from "../PermissionCard";

const ask = (tool_name: string, summary: string, input: unknown): PendingApproval =>
  ({ request_id: "r1", kind: "permission", tool_name, summary, input, questions: [] });

const meta = {
  title: "Chat/PermissionCard",
  component: PermissionCard,
  args: { runner: "claude", onAnswer: () => {} },
  decorators: [(Story) => <div className="max-w-xl p-6"><Story /></div>],
} satisfies Meta<typeof PermissionCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CreateTasks: Story = {
  args: {
    approval: ask("mcp__engineer__icm_create_managed_tasks", "icm_create_managed_tasks", {
      tasks: [{ title: "Add greetAll for several names" }, { title: "Add farewell with its test" }],
    }),
  },
};
export const RunCommand: Story = {
  args: { approval: ask("Bash", "npm test -- --watch=false", { command: "npm test -- --watch=false" }) },
};
export const SaveDocument: Story = {
  args: {
    approval: ask("mcp__engineer__icm_submit_artifact", "plan.md", {
      path: "plan.md",
      content: "# Plan\n\n1. Add greetAll\n2. Add farewell\n\nBoth keep the current exports as they are.",
    }),
  },
};
export const ToolOfSomeoneElse: Story = {
  args: { approval: ask("mcp__notes__delete_page", '{"page":"Roadmap"}', { page: "Roadmap" }) },
};
