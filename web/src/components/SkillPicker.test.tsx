// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatSkills, SkillPicker } from "./SkillPicker";

afterEach(cleanup);

it("completes skill mentions and leaves unrelated messages alone", () => {
  const pick = vi.fn();
  const skills = [
    { name: "story", description: "Write stories" },
    { name: "story-board", description: "Draw scenes" },
  ];
  const panel = (draft: string) => (
    <ChatSkills value={skills}>
      <SkillPicker draft={draft} onPick={pick}>
        <input />
      </SkillPicker>
    </ChatSkills>
  );
  const view = render(panel("$"));
  const editor = screen.getByRole("textbox");
  fireEvent.focus(editor);
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(editor, { key: "ArrowDown" });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(pick).toHaveBeenCalledWith("$story-board ");
  view.rerender(panel("$story-b"));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  for (const draft of [
    "/",
    "/story",
    "$story prompt",
    "$unknown",
    "/tmp/path",
    "use /story",
    "/story prompt",
    "/unknown",
  ]) {
    view.rerender(panel(draft));
    expect(screen.queryByRole("listbox")).toBeNull();
  }
});

it("shows personal and workspace skills with plugin skills for the active session", async () => {
  const pick = vi.fn();
  const lookup = vi.fn().mockResolvedValue(
    Response.json([
      { name: "example", description: "Local", source: "Personal", alias: "personal:example" },
      { name: "repo", description: "Project", source: "Workspace", alias: "repo" },
      { name: "example", description: "Plugin", source: "Plugin", alias: "example" },
    ]),
  );
  vi.stubGlobal("fetch", lookup);
  try {
    render(
      <ChatSkills value={[{ name: "example", description: "Use example" }]}>
        <SkillPicker draft="$" session="workspace=demo&item=test&session=s" runner="codex" onPick={pick}>
          <input />
        </SkillPicker>
      </ChatSkills>,
    );
    fireEvent.focus(screen.getByRole("textbox"));
    await screen.findByText("Personal");
    expect(screen.getByText("Workspace")).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    fireEvent.click(screen.getByText("$personal:example"));
    expect(pick).toHaveBeenCalledWith("$personal:example ");
    expect(lookup.mock.calls[0][0]).toBe("/api/chat/skills?workspace=demo&item=test&session=s");
  } finally {
    vi.unstubAllGlobals();
  }
});
