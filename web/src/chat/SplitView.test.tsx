// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { SplitView } from "./SplitView";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
const line = () => screen.getByRole("separator", { name: "Width of the side panel" });
const width = () => line().getAttribute("aria-valuenow");

test("the arrow keys move the line, within limits, and the width is remembered", () => {
  const { unmount } = render(<SplitView side="Panel">Chat</SplitView>);
  expect(width()).toBe("45");
  fireEvent.keyDown(line(), { key: "ArrowLeft" });
  expect(width()).toBe("50");
  fireEvent.keyDown(line(), { key: "End" });
  fireEvent.keyDown(line(), { key: "ArrowLeft" });
  expect(width()).toBe("75");
  unmount();
  render(<SplitView side="Panel">Chat</SplitView>);
  expect(width()).toBe("75");
});

test("there is no line without a panel", () => {
  render(<SplitView side={false}>Chat</SplitView>);
  expect(screen.queryByRole("separator")).toBeNull();
});
