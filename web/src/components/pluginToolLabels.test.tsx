// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { reduceActivity } from "../utils/chatActivity";
import { ToolCallCard } from "./AgentChatView";
import { PluginToolLabels, pluginToolLabels } from "./pluginToolLabels";

afterEach(cleanup);

const labels = pluginToolLabels([
  { manifest: { id: "sql", name: "SQL MCP" }, enabled: true, tools: ["sql_list_databases"] },
  { manifest: { id: "my_team", name: "Team" }, enabled: true, tools: ["my_team_getIssues"] },
  { manifest: { id: "old", name: "Old" }, enabled: false, tools: ["old_run"] },
]);

function row(name: string, server?: string) {
  return render(
    <PluginToolLabels value={labels}>
      <ToolCallCard name={name} server={server} input={{}} onPreviewImage={() => {}} />
    </PluginToolLabels>,
  );
}

it("shows the Claude identifier only after expanding a registered tool", () => {
  const raw = "mcp__engineer__sql_list_databases";
  row(raw);
  expect(screen.queryByText(raw)).toBeNull();
  fireEvent.click(screen.getByText("SQL MCP · List databases"));
  expect(screen.getByText(raw)).toBeTruthy();
});

it("keeps the Codex server in streamed activity and labels community tools", () => {
  const [msg] = reduceActivity([], {
    type: "tool_call",
    call_id: "1",
    name: "my_team_getIssues",
    mcp_server: "engineer",
  });
  const block = msg.blocks[0];
  if (block.type !== "tool_call") throw Error("Expected tool call");
  row(block.name, block.mcp_server);
  expect(screen.getByText("Team · Get issues")).toBeTruthy();
});

it.each([
  ["sql_list_databases", "other"],
  ["sql_list_databases", undefined],
  ["mcp__other__sql_list_databases", undefined],
  ["mcp__engineer__sql_unknown", undefined],
  ["mcp__engineer__old_run", undefined],
  ["list_work_items", "engineer"],
])("leaves %s from %s unchanged", (name, server) => {
  row(name, server);
  expect(screen.getByText(name)).toBeTruthy();
});
