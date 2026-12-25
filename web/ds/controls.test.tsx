import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RiAddLine, RiCodeLine, RiEyeLine } from "@remixicon/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Button } from "./Button";
import { ButtonGroup, GroupButton } from "./ButtonGroup";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "./Dialog";
import { Segmented } from "./Segmented";
import { Spinner } from "./Spinner";
import { Switch } from "./Switch";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "./Table";
import { Tag } from "./Tag";

const checked = (role: string, name: string) => {
  const control = screen.getByRole(role, { name });
  return control instanceof HTMLInputElement ? control.checked : control.getAttribute("aria-checked") === "true";
};

beforeEach(() => {
  vi.stubGlobal("CSS", { ...globalThis.CSS, escape: (text: string) => text });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Switch", () => {
  test("turns on when pressed and says so", () => {
    const onChange = vi.fn();
    render(<Switch onChange={onChange}>Run automatically</Switch>);
    const control = screen.getByRole("switch", { name: "Run automatically" });
    expect(checked("switch", "Run automatically")).toBe(false);

    fireEvent.click(control);

    expect(onChange).toHaveBeenCalledWith(true);
    expect(checked("switch", "Run automatically")).toBe(true);
  });

  test("is switched off for the browser too while disabled", () => {
    render(<Switch isDisabled>Run automatically</Switch>);
    expect((screen.getByRole("switch") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("Segmented", () => {
  function Demo({ onChange }: { onChange: (id: string) => void }) {
    const [value, setValue] = useState<"read" | "write">("read");
    return (
      <Segmented
        label="Mode"
        value={value}
        onChange={(id) => {
          setValue(id);
          onChange(id);
        }}
        options={[
          { id: "read", label: "Read", icon: RiEyeLine },
          { id: "write", label: "Write", icon: RiCodeLine },
        ]}
      />
    );
  }

  test("marks the chosen option and moves when another is pressed", () => {
    const onChange = vi.fn();
    render(<Demo onChange={onChange} />);
    const group = screen.getByRole("radiogroup", { name: "Mode" });
    expect(checked("radio", "Read")).toBe(true);

    fireEvent.click(within(group).getByRole("radio", { name: "Write" }));

    expect(onChange).toHaveBeenCalledWith("write");
    expect(checked("radio", "Write")).toBe(true);
  });

  test("keeps the current option chosen when it is pressed again", () => {
    const onChange = vi.fn();
    render(<Demo onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Read" }));
    expect(checked("radio", "Read")).toBe(true);
  });
});

describe("ButtonGroup", () => {
  test("names the group and each icon-only button", () => {
    const onPress = vi.fn();
    render(
      <ButtonGroup label="View">
        <GroupButton icon={RiEyeLine} label="Preview" isSelected onPress={onPress} />
        <GroupButton icon={RiCodeLine} label="Source" isSelected={false} />
      </ButtonGroup>,
    );
    const group = screen.getByRole("group", { name: "View" });
    const preview = within(group).getByRole("button", { name: "Preview" });
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Source" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(preview);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("Spinner", () => {
  test("tells screen readers what is loading", () => {
    render(<Spinner label="Loading the board" />);
    expect(screen.getByRole("progressbar", { name: "Loading the board" })).toBeTruthy();
  });
});

describe("Tag", () => {
  test("uses the failure colour only for the fail tone", () => {
    render(
      <>
        <Tag>plain</Tag>
        <Tag tone="fail">broken</Tag>
      </>,
    );
    expect(screen.getByText("broken").className).toContain("text-fail");
    expect(screen.getByText("plain").className).not.toContain("fail");
  });
});

describe("Button", () => {
  test("a tip names an icon-only use without changing what is pressed", () => {
    const onPress = vi.fn();
    render(
      <Button icon={RiAddLine} size="tiny" tip="Add a task" onPress={onPress}>
        Add
      </Button>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("Table", () => {
  test("is a named grid with its headers and rows", () => {
    render(
      <Table label="Input resolution">
        <TableHeader>
          <TableColumn isRowHeader>Artifact</TableColumn>
          <TableColumn>Status</TableColumn>
        </TableHeader>
        <TableBody>
          <TableRow id="plan">
            <TableCell>plan.md</TableCell>
            <TableCell>Resolved</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const grid = screen.getByRole("grid", { name: "Input resolution" });
    expect(within(grid).getByRole("columnheader", { name: "Status" })).toBeTruthy();
    expect(within(grid).getByRole("rowheader", { name: "plan.md" })).toBeTruthy();
  });
});

describe("DialogFrame", () => {
  function Frame({ onOpenChange, isBusy = false }: { onOpenChange: (open: boolean) => void; isBusy?: boolean }) {
    return (
      <DialogFrame isOpen onOpenChange={onOpenChange} isBusy={isBusy} placement="end">
        <DialogHeader title="Node details" description="Attempt 1" />
        <DialogBody>Body</DialogBody>
        <DialogFooter>
          <Button variant="secondary">Done</Button>
        </DialogFooter>
      </DialogFrame>
    );
  }

  test("is named by its header and closes from the header's button", () => {
    const onOpenChange = vi.fn();
    render(<Frame onOpenChange={onOpenChange} />);
    expect(screen.getByRole("dialog", { name: "Node details" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("does not close on Escape while work is in progress", () => {
    const onOpenChange = vi.fn();
    render(<Frame onOpenChange={onOpenChange} isBusy />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
