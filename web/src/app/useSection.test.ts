// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useSection } from "./useSection";

beforeEach(() => window.sessionStorage.clear());

test("remembers the open page in this browser tab", () => {
  const first = renderHook(useSection);
  act(() => first.result.current.select("settings"));
  first.unmount();
  expect(renderHook(useSection).result.current.section).toBe("settings");
});

test("asks before unsaved changes are left behind", () => {
  const { result } = renderHook(useSection);
  act(() => result.current.open("workspaces"));
  act(() => result.current.setDirty(true));
  act(() => result.current.select("board"));
  expect(result.current.section).toBe("workspaces");
  expect(result.current.isLeaving).toBe(true);

  act(() => result.current.stay());
  expect(result.current.isLeaving).toBe(false);

  const action = vi.fn();
  act(() => result.current.leave(action));
  expect(action).not.toHaveBeenCalled();
  act(() => result.current.discard());
  expect(action).toHaveBeenCalledOnce();
  act(() => result.current.select("board"));
  expect(result.current.section).toBe("board");
});
