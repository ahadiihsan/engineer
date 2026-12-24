import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";

/** What the design system's controls need from the browser and jsdom does not have. */
export function stubBrowser() {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  Element.prototype.scrollIntoView = vi.fn();
}

type Name = string | RegExp;

export const press = (name: Name) => fireEvent.click(screen.getByRole("button", { name }));

export const pick = (name: Name) => fireEvent.click(screen.getByRole("radio", { name }));

export const toggle = (name: Name) => fireEvent.click(screen.getByRole("switch", { name }));

/** Skips the "About …" button that shares the label's words. */
export const type = (label: Name, value: string) => (
  fireEvent.change(screen.getByLabelText(label, { selector: "input, textarea" }), { target: { value } })
);

function selectTrigger(label: Name) {
  const triggers = screen.getAllByRole("button", { name: label }).filter((button) => button.getAttribute("aria-haspopup") === "listbox");
  if (triggers.length !== 1) throw new Error(`Expected one select named ${label}, found ${triggers.length}`);
  return triggers[0];
}

export async function openSelect(label: Name) {
  fireEvent.click(selectTrigger(label));
  return within(await screen.findByRole("listbox")).getAllByRole("option");
}

/** Picks an option by how its text starts. */
export async function choose(label: Name, option: string) {
  const found = (await openSelect(label)).find(({ textContent }) => textContent?.startsWith(option));
  if (!found) throw new Error(`No option starts with ${option}`);
  fireEvent.click(found);
}
