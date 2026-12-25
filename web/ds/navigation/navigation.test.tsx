import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AppFrame } from "./AppFrame";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import type { NavigationItem } from "./types";

afterEach(cleanup);

const items: NavigationItem<"home" | "board">[] = [
  { id: "home", label: "Home", icon: "dashboard", shortcut: { label: "Alt + 1", keys: "Alt+1" } },
  { id: "board", label: "Board", icon: "board", shortcut: { label: "Alt + 2", keys: "Alt+2" } },
];

describe.each([["sidebar", Sidebar], ["topbar", Topbar]] as const)("%s", (_name, Navigation) => {
  test("lists the pages and marks the current one", () => {
    render(<Navigation items={items} current="board" onSelect={vi.fn()} tools={null} />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getAllByRole("button").map((button) => button.getAttribute("aria-current"))).toEqual([null, "page"]);
  });

  test("opens the page that was pressed", () => {
    const onSelect = vi.fn();
    render(<Navigation items={items} current="board" onSelect={onSelect} tools={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(onSelect).toHaveBeenCalledWith("home");
  });

  test("tells screen readers the shortcut", () => {
    render(<Navigation items={items} current="board" onSelect={vi.fn()} tools={null} />);
    expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-keyshortcuts")).toBe("Alt+1");
  });
});

test("the page is the main region, and the first link skips to it", () => {
  render(<AppFrame hasSidebar navigation={<nav />}>Page</AppFrame>);
  const link = screen.getByRole("link", { name: "Skip to page" });
  expect(link.getAttribute("href")).toBe(`#${screen.getByRole("main").id}`);
});

describe("collapsing the sidebar", () => {
  const props = { items, current: "board", onSelect: vi.fn(), tools: null } as const;

  test("keeps keyboard focus on the same button when it opens and closes", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<Sidebar {...props} onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: "Collapse sidebar" });
    button.focus();
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<Sidebar {...props} isRail onToggle={onToggle} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }));
  });

  test("a rail with no room to open has no toggle", () => {
    render(<Sidebar {...props} isRail />);
    expect(screen.queryByRole("button", { name: /sidebar/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Board" })).toBeTruthy();
  });
});
