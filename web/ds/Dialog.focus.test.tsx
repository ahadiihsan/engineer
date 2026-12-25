// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DialogFrame } from "./Dialog";

beforeEach(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Change = "stays" | "goes away" | "is turned off";
let change: (next: Change) => void;

function Window() {
  const [state, setState] = useState<Change>("stays");
  change = setState;
  return (
    <DialogFrame isOpen onOpenChange={() => {}} label="Work">
      <input aria-label="Tag" />
      {state !== "goes away" && <button type="button" disabled={state === "is turned off"}>Allow</button>}
    </DialogFrame>
  );
}

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)); });

it.each<Change>(["goes away", "is turned off"])("takes the focus when the pressed button %s", async (next) => {
  render(<Window />);
  const button = screen.getByRole("button", { name: "Allow" });
  act(() => button.focus());
  await settle();
  // Browsers report the lost focus just before they take the element away; jsdom does not.
  act(() => {
    button.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    change(next);
  });
  await settle();
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Work" }));
});

it("leaves the focus alone when it only moves on", async () => {
  render(<Window />);
  act(() => screen.getByRole("button", { name: "Allow" }).focus());
  act(() => screen.getByRole("textbox", { name: "Tag" }).focus());
  await settle();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Tag" }));
});
