import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatCitation } from "../types";
import { RichMarkdown } from "./RichMarkdown";

afterEach(cleanup);

it("opens explicit citation targets without binding literal numbers or inline code", () => {
  const resource: ChatCitation = {
    id: 2,
    kind: "resource",
    title: "Delivery",
    resource_id: "res-delivery",
    citation_marker: "[cite:aaaa-1]",
    resolvable: true,
  };
  const code: ChatCitation = {
    id: 4,
    kind: "code",
    title: "/repo/src/lib.rs",
    path: "/repo/src/lib.rs",
    start_line: 9,
    end_line: 12,
    symbol: "deliver",
    citation_marker: "[cite:bbbb]",
    resolvable: true,
  };
  const open = vi.fn();
  const { container } = render(
    <RichMarkdown
      content={"Delivery [cite:aaaa-1]. Array index [2]. Code [cite:bbbb]. Literal `[cite:bbbb]`."}
      citations={[resource, code]}
      onOpenCitation={open}
    />,
  );

  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(container.textContent).toContain("Array index [2]");
  expect(container.querySelector("code")?.textContent).toBe("[cite:bbbb]");

  fireEvent.click(screen.getByRole("button", { name: "Citation 2: Delivery" }));
  fireEvent.click(screen.getByRole("button", { name: "Citation 4: /repo/src/lib.rs:9-12" }));
  expect(open.mock.calls).toEqual([[resource], [code]]);
});
