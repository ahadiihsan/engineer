import { describe, expect, test } from "vitest";
import type { WorkspaceSummary } from "../../types";
import { bodyOf, draftOf, foldersWithoutCheck, isSameDraft, parallelTasksError, parseProject } from "./settingsDraft";

const workspace: WorkspaceSummary = { id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] };

describe("parseProject", () => {
  test("reads the address of a Project, also of one of its views", () => {
    const project = { title: "My-Org/projects/12", url: "https://github.com/orgs/my-org/projects/12" };
    expect(parseProject("https://github.com/orgs/My-Org/projects/12", [])).toEqual(project);
    expect(parseProject(" https://github.com/orgs/My-Org/projects/12/views/3?x=1 ", [])).toEqual(project);
    expect(parseProject("https://github.com/orgs/my-org/projects/12", [project])).toEqual({ error: expect.stringContaining("already") });
  });

  test.each(["", "github.com/orgs/a/projects/1", "https://github.com/users/a/projects/1", "https://evil.test/orgs/a/projects/1", "https://github.com/orgs/a/projects/0"])(
    "refuses %s", (address) => expect(parseProject(address, [])).toHaveProperty("error"));
});

test.each([["1", true], ["16", true], ["0", false], ["17", false], ["2.5", false], ["", false], ["two", false]])(
  "%s tasks at the same time is allowed: %s",
  (parallelTasks, isAllowed) => expect(!parallelTasksError({ ...draftOf(workspace), parallelTasks })).toBe(isAllowed));

test("knows when something changed", () => {
  const draft = draftOf(workspace);
  expect(isSameDraft(draft, draftOf(workspace))).toBe(true);
  expect(isSameDraft(draft, { ...draft, folders: ["/code"] })).toBe(false);
  expect(bodyOf({ ...draft, parallelTasks: "4" }).dev_execution.max_parallel_tasks).toBe(4);
});

test("sends only the check commands that changed", () => {
  const target = { name: "shop", base_branch: "main", exists: true };
  const saved = draftOf({ ...workspace, targets: [
    { ...target, path: "/code/shop", verify_cmd: "npm test" },
    { ...target, path: "/code/api", verify_cmd: "cargo test" },
  ] });
  expect(saved.checkCommands["/code/shop"]).toBe("npm test");
  expect(bodyOf({ ...saved, parallelTasks: "4" }).check_commands).toEqual({});
  const checkCommands = { ...saved.checkCommands, "/code/shop": "", "/code/api": " cargo test ", "/code/new": "make check" };
  const edited = { ...saved, checkCommands, folders: [...saved.folders, "/code/new", "/code/other"] };
  expect(bodyOf(edited).check_commands).toEqual({ "/code/shop": "", "/code/new": "make check" });
  expect(foldersWithoutCheck(edited)).toEqual(["/code/shop", "/code/other"]);
  expect(bodyOf({ ...edited, folders: ["/code/api"] }).check_commands).toEqual({});
});
