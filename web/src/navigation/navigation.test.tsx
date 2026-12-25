import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applySavedTheme, changeTheme, useThemeMode } from "../utils/theme";
import { AppNavigation } from "./AppNavigation";
import { animateLayoutChange } from "./layoutTransition";
import { useNavigation } from "./useNavigation";

let isWide = true;
let isMotionReduced = true;

beforeEach(() => {
  isWide = true;
  isMotionReduced = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") ? isMotionReduced : isWide,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  vi.unstubAllGlobals();
});

describe("useNavigation", () => {
  test("remembers the layout and the collapsed sidebar", () => {
    const first = renderHook(useNavigation);
    act(() => first.result.current.changeLayout("sidebar"));
    act(() => first.result.current.toggleSidebar?.());
    first.unmount();

    const { result } = renderHook(useNavigation);
    expect(result.current.layout).toBe("sidebar");
    expect(result.current.isRail).toBe(true);
  });

  test("reads the settings people already have", () => {
    window.localStorage.setItem("engineer.navigationLayout", "sidebar");
    window.localStorage.setItem("engineer.sidebarCollapsed", "true");
    const { result } = renderHook(useNavigation);
    expect(result.current).toMatchObject({ layout: "sidebar", isRail: true });
  });

  test("shows a rail that cannot open on a narrow screen, without forgetting the choice", () => {
    window.localStorage.setItem("engineer.sidebarCollapsed", "false");
    isWide = false;
    const narrow = renderHook(useNavigation);
    expect(narrow.result.current).toMatchObject({ isRail: true, toggleSidebar: undefined });
    narrow.unmount();

    isWide = true;
    expect(renderHook(useNavigation).result.current.isRail).toBe(false);
  });
});

describe("AppNavigation", () => {
  const show = (onSelect = vi.fn()) => {
    render(
      <AppNavigation
        section="board"
        onSelect={onSelect}
        layout="sidebar"
        isRail={false}
        limits={[]}
        areLimitsLoading={false}
        onRefreshLimits={vi.fn()}
      />,
    );
    return onSelect;
  };

  test("Alt and a number opens that page and moves focus to it", () => {
    const onSelect = show();
    fireEvent.keyDown(window, { code: "Digit2", altKey: true });
    expect(onSelect).toHaveBeenCalledWith("workspaces");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Workspaces" }));
  });

  test.each([
    ["another modifier is held", { code: "Digit2", altKey: true, shiftKey: true }],
    ["there is no such page", { code: "Digit9", altKey: true }],
    ["Alt is not held", { code: "Digit2" }],
  ])("does nothing when %s", (_name, keys) => {
    const onSelect = show();
    fireEvent.keyDown(window, keys);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("the shortcuts wait while a dialog is open", () => {
    const onSelect = show();
    render(<div role="dialog" />);
    fireEvent.keyDown(window, { code: "Digit2", altKey: true });
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("changes the theme", () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  });
});

test("a dropped layout animation is not an error", async () => {
  isMotionReduced = false;
  const page = document.createElement("div");
  page.animate = vi.fn();
  page.getAnimations = () => [];
  vi.stubGlobal("CSS", { supports: () => true });
  const update = vi.fn();
  Object.assign(document, {
    startViewTransition: ({ update: run }: { update: () => void }) => {
      run();
      return { ready: Promise.reject(new Error("skipped")), finished: Promise.resolve() };
    },
  });
  animateLayoutChange(page, "sidebar", update);
  await Promise.resolve();
  Reflect.deleteProperty(document, "startViewTransition");
  expect(update).toHaveBeenCalledOnce();
});

describe("theme", () => {
  test("reads the theme people already have", () => {
    window.localStorage.setItem("boardui:theme", "dark");
    applySavedTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  test("is remembered and shown again", async () => {
    await changeTheme("dark");
    document.documentElement.classList.remove("dark");
    applySavedTheme();
    expect(renderHook(useThemeMode).result.current).toBe("dark");
  });

  test("still changes when the browser drops the animation", async () => {
    isMotionReduced = false;
    const drop = () => Promise.reject(new Error("skipped"));
    Object.assign(document, { startViewTransition: () => ({ ready: drop(), finished: drop() }) });
    await changeTheme("dark");
    Reflect.deleteProperty(document, "startViewTransition");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.querySelector("style")).toBeNull();
  });
});
