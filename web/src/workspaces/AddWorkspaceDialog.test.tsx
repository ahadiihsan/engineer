// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubBrowser } from "../testing/chatSocket";
import { AddWorkspaceDialog } from "./AddWorkspaceDialog";

const onAdded = vi.fn();
const onClose = vi.fn();
let body: unknown;
let isTaken: boolean;

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  isTaken = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/pick-folder") return Response.json("/code/shop");
    body = JSON.parse(String(init?.body));
    return isTaken ? Response.json({ error: "This name is taken." }, { status: 409 }) : Response.json({ id: "shop" });
  }));
  render(<AddWorkspaceDialog isOpen onClose={onClose} onAdded={onAdded} />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });

test("names the workspace after the folder that was picked", async () => {
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add workspace" }).disabled).toBe(true);
  press("Browse…");
  await waitFor(() => expect(field("Workspace name").value).toBe("shop"));
  press("Add workspace");
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith("shop"));
  expect(body).toEqual({ id: "shop", target_path: "/code/shop", base_branch: "main" });
  expect(onClose).toHaveBeenCalled();
});

test("stays open with what was typed when the name is taken", async () => {
  isTaken = true;
  fireEvent.change(field("Workspace name"), { target: { value: "payments" } });
  press("Add workspace");
  expect((await screen.findByRole("alert")).textContent).toBe("This name is taken.");
  expect(field("Workspace name").value).toBe("payments");
  expect(body).toEqual({ id: "payments" });
  expect(onClose).not.toHaveBeenCalled();
});

test("follows a typed folder path until a name is typed", () => {
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  type("Project folder (optional)", "/c");
  type("Project folder (optional)", "/code/shop");
  expect(field("Workspace name").value).toBe("shop");
  type("Workspace name", "payments");
  type("Project folder (optional)", "/code/shops");
  expect(field("Workspace name").value).toBe("payments");
});
