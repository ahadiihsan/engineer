import { expect, test } from "vitest";
import type { ChatCitation } from "../types";
import { citationTab, fileTab } from "./panelTabs";

const citation = (rest: Partial<ChatCitation>) => ({ id: 1, kind: "file", title: "", resolvable: true, ...rest }) as ChatCitation;

test("the same file has one tab, whatever line it was opened at", () => {
  const at = fileTab("alpha", { ref: "app/src/main.ts:12", line: 12 });
  expect(at).toMatchObject({ id: "file:app/src/main.ts", title: "main.ts", line: 12 });
  expect(fileTab("alpha", { ref: "app/src/main.ts#L40" }).id).toBe(at.id);
});

test("a source keeps its name and a sensible range of lines", () => {
  expect(citationTab("alpha", citation({ resource_id: "r1", title: "Guide", path: "docs/guide.md", start_line: 9, end_line: 3 })))
    .toMatchObject({ id: "res:r1", title: "Guide", line: 9, endLine: 9 });
  expect(citationTab("alpha", citation({ path: "docs/guide.md", start_line: 0 }))).toMatchObject({ title: "guide.md", line: undefined });
});

test("a source that points at nothing has no tab", () => {
  expect(citationTab("alpha", citation({ title: "Somewhere" }))).toBeNull();
});
