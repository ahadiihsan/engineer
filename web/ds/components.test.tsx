import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RiAddLine } from "@remixicon/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Button, IconButton } from "./Button";
import { cx } from "./cx";
import { EmptyState } from "./EmptyState";
import { FilterGroup } from "./FilterGroup";
import { Meter } from "./Meter";
import { NavItem } from "./NavItem";
import { SearchField, TextField } from "./TextField";
import { Skeleton } from "./Skeleton";
import { Popover } from "./Popover";
import { ThemeSwitch } from "./ThemeSwitch";
import { STATES, Status, StatusMark } from "./Status";

afterEach(cleanup);

describe("cx", () => {
  test("keeps a text size next to a text colour", () => {
    expect(cx("text-label", "text-ink")).toBe("text-label text-ink");
  });

  test("lets the last corner size win", () => {
    expect(cx("rounded-control", "rounded-card")).toBe("rounded-card");
  });
});

describe("Button", () => {
  test("runs its action", () => {
    const onPress = vi.fn();
    render(<Button onPress={onPress}>Save</Button>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  test("does not run twice while it is working, and keeps its name", () => {
    const onPress = vi.fn();
    render(<Button isPending onPress={onPress}>Save</Button>);
    const button = screen.getByRole("button", { name: /Save/ });
    fireEvent.click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  test.each([
    ["Button", <Button key="b" isPending>Save</Button>],
    ["IconButton", <IconButton key="i" isPending icon={RiAddLine} label="Save" />],
  ])("a working %s says so to screen readers", (_name, button) => {
    render(button);
    expect(screen.getByRole("progressbar", { name: "Working" })).toBeTruthy();
  });

  test("does nothing when disabled", () => {
    const onPress = vi.fn();
    render(<Button isDisabled onPress={onPress}>Save</Button>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

test("IconButton is announced by its label", () => {
  render(<IconButton icon={RiAddLine} label="New work item" />);
  expect(screen.getByRole("button", { name: "New work item" })).toBeTruthy();
});

describe("FilterGroup", () => {
  const options = [{ id: "all", label: "All" }, { id: "issues", label: "Issues", count: 3 }];

  test("reports the filter that was picked", () => {
    const onChange = vi.fn();
    render(<FilterGroup label="Filter work items" options={options} value="all" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /Issues/ }));
    expect(onChange).toHaveBeenCalledWith("issues");
  });

  test("pressing the picked filter again changes nothing", () => {
    const onChange = vi.fn();
    render(<FilterGroup label="Filter work items" options={options} value="all" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("NavItem", () => {
  test("marks the page you are on", () => {
    render(<NavItem icon="board" label="Board" isCurrent />);
    expect(screen.getByRole("button", { name: "Board" }).getAttribute("aria-current")).toBe("page");
  });

  test("keeps its name when the sidebar is collapsed", () => {
    render(<NavItem icon="board" label="Board" isRail />);
    expect(screen.getByRole("button", { name: "Board" })).toBeTruthy();
  });
});

describe("fields", () => {
  test("an error replaces the hint and is tied to the input", () => {
    render(<TextField label="Name" hint="Shown on the board" error="Name is required" />);
    const input = screen.getByRole("textbox", { name: "Name" });
    const described = document.getElementById(input.getAttribute("aria-describedby")?.split(" ")[0] ?? "");
    expect(described?.textContent).toBe("Name is required");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("Shown on the board")).toBeNull();
  });

  test("a required field left empty is marked when the form is sent", () => {
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(<form onSubmit={onSubmit}><TextField label="Name" isRequired /></form>);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
    act(() => void input.form?.requestSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  test("an error from the server does not stop the form being sent again", () => {
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(<form onSubmit={onSubmit}><TextField label="Name" defaultValue="shop" error="That name is taken" /></form>);
    act(() => void screen.getByRole<HTMLInputElement>("textbox").form?.requestSubmit());
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  test("Escape clears a search", () => {
    const onChange = vi.fn();
    render(<SearchField label="Search cards" value="login" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onChange).toHaveBeenCalledWith("");
  });
});

describe("Status", () => {
  test("says its state in words", () => {
    render(<Status state="attention">Needs you</Status>);
    expect(screen.getByText("Needs you")).toBeTruthy();
  });

  test("gives every state its own shape, so colour is never needed to tell them apart", () => {
    const shapes = STATES.map((state) => {
      const { container } = render(<StatusMark state={state} />);
      const svg = container.querySelector("svg");
      svg?.removeAttribute("class");
      return svg?.outerHTML;
    });
    expect(shapes.every(Boolean)).toBe(true);
    expect(new Set(shapes).size).toBe(STATES.length);
  });
});

describe("ThemeSwitch", () => {
  test("the small one offers the other theme", () => {
    const onChange = vi.fn();
    render(<ThemeSwitch variant="icon" theme="dark" onChange={onChange} />);
    const button = screen.getByRole("button", { name: "Use light mode" });
    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith("light", button);
  });

  test("the wide one shows both and marks the one in use", () => {
    const onChange = vi.fn();
    render(<ThemeSwitch variant="wide" theme="light" onChange={onChange} />);
    expect(screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(onChange.mock.calls[0][0]).toBe("dark");
  });
});

test("a popover's content can be scrolled with the keyboard", () => {
  // The test browser has no CSS.escape.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  render(<Popover title="Limits" trigger={<Button>Open</Button>}>A long list</Popover>);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByText("A long list").tabIndex).toBe(0);
  vi.unstubAllGlobals();
});

test("Meter says what it measures and how much is left", () => {
  render(<Meter owner="Claude" label="Weekly" value={12} valueText="12% left" isLow />);
  const meter = screen.getByRole("meter", { name: "Claude Weekly" });
  expect(meter.getAttribute("aria-valuenow")).toBe("12");
  expect(meter.getAttribute("aria-valuetext")).toBe("12% left");
});

test("Skeleton tells screen readers what is loading, and hides its lines from them", () => {
  render(<Skeleton label="Loading chats" rows={4} />);

  const status = screen.getByRole("status");

  expect(status.textContent).toBe("Loading chats");
  expect(status.querySelectorAll("[aria-hidden]")).toHaveLength(4);
});

test("EmptyState shows its title, what belongs there and the way to get it", () => {
  render(
    <EmptyState title="Nothing here yet" icon={RiAddLine} action={<Button onPress={() => {}}>Add a file</Button>}>
      Files agents can search show up here.
    </EmptyState>,
  );

  expect(screen.getByText("Nothing here yet")).toBeTruthy();
  expect(screen.getByText("Files agents can search show up here.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add a file" })).toBeTruthy();
});

describe("cx keeps the design system's own names apart", () => {
  test("a later shadow replaces an earlier one", () => {
    expect(cx("shadow-rest", "shadow-lift")).toBe("shadow-lift");
  });

  test("a text size does not remove a text colour", () => {
    expect(cx("text-ink", "text-display")).toBe("text-ink text-display");
  });
});
