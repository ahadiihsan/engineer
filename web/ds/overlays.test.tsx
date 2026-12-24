import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Button } from "./Button";
import { ConfirmDialog, Dialog } from "./Dialog";
import { Notice } from "./Notice";
import { Select } from "./Select";
import { Tabs } from "./Tabs";
import { TextField } from "./TextField";

const scrollIntoView = vi.fn<(this: Element) => void>();
beforeEach(() => {
  vi.stubGlobal("CSS", { ...globalThis.CSS, escape: (text: string) => text });
  // jsdom has no layout, so it can't scroll.
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Dialog", () => {
  test("is named by its title and closes with Escape", () => {
    const onClose = vi.fn();
    render(<Dialog isOpen onClose={onClose} title="Add workspace">Body</Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Add workspace" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("can't be closed while it is busy", () => {
    const onClose = vi.fn();
    render(<Dialog isOpen isBusy onClose={onClose} title="Add workspace">Body</Dialog>);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  test("submits its form once, and not while busy", () => {
    const onSubmit = vi.fn();
    const form = (isBusy: boolean) => (
      <Dialog
        isOpen
        isBusy={isBusy}
        onClose={() => {}}
        title="Add workspace"
        onSubmit={onSubmit}
        footer={<Button type="submit">Add</Button>}
      >
        <TextField label="Name" />
      </Dialog>
    );
    const { rerender } = render(form(false));
    fireEvent.submit(screen.getByRole("textbox", { name: "Name" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    rerender(form(true));
    fireEvent.submit(screen.getByRole("textbox", { name: "Name" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});

describe("ConfirmDialog", () => {
  const props = { isOpen: true, title: "Remove payments?", description: "Files stay on disk.", confirmLabel: "Remove" };

  test("starts on the safe choice", async () => {
    render(<ConfirmDialog {...props} onClose={() => {}} onConfirm={() => {}} />);
    expect(screen.getByRole("alertdialog", { name: "Remove payments?" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })));
  });

  test("shows why it failed and lets the user try again", () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...props} onClose={() => {}} onConfirm={onConfirm} error="The server said no." />);
    expect(screen.getByRole("alert").textContent).toBe("The server said no.");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

test("Select shows its value and reports a new one", () => {
  const onChange = vi.fn();
  const options = [{ id: "squash", label: "Squash" }, { id: "merge", label: "Merge commit" }];
  render(<Select label="Merge strategy" options={options} value="squash" onChange={onChange} />);
  const button = screen.getByRole("button", { name: /Merge strategy/ });
  expect(button.textContent).toContain("Squash");
  fireEvent.click(button);
  fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Merge commit" }));
  expect(onChange).toHaveBeenCalledWith("merge");
});

test("Tabs shows one part and keeps what was typed where asked", () => {
  const tabs = [
    { id: "files", label: "Files", count: 2, content: <p>Two files</p> },
    { id: "settings", label: "Settings", content: <TextField label="Name" />, keepsState: true },
  ];
  const onChange = vi.fn();
  const { rerender } = render(<Tabs label="Workspace" tabs={tabs} value="settings" onChange={onChange} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "draft" } });
  fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
  expect(onChange).toHaveBeenCalledWith("files");

  rerender(<Tabs label="Workspace" tabs={tabs} value="files" onChange={onChange} />);
  expect(screen.getByText("Two files")).toBeTruthy();
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole("tab", { name: /Files/ }));
  expect(screen.getByRole("textbox", { name: "Name" }).closest("[data-inert]")).toBeTruthy();
  rerender(<Tabs label="Workspace" tabs={tabs} value="settings" onChange={onChange} />);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("draft");
});

test("Notice reads errors aloud at once", () => {
  render(<><Notice tone="error">Broken</Notice><Notice>Saved</Notice></>);
  expect(screen.getByRole("alert").textContent).toBe("Broken");
  expect(screen.getByRole("status").textContent).toBe("Saved");
});
