// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PolicyLibraryView } from "./PolicyLibraryView";
import { addEntry, button, click, failure, field, openTab, pick, startServer, type } from "./testServer";

const STORAGE_KEY = "engineer.icm.defaultActor.demo";
const sam = { id: "sam", name: "Sam", roles: ["lead"], description: "Leads" };
const alex = { id: "alex", name: "Alex", roles: [], description: "" };

let server: ReturnType<typeof startServer>;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  server = startServer({ actors: [sam, alex] });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function openActors() {
  render(<PolicyLibraryView workspaceId="demo" />);
  openTab(/^Participants/);
  await waitFor(() => expect(screen.queryByText("Loading actors.yaml…")).toBeNull());
}

const values = (name: RegExp) => screen.queryAllByRole<HTMLInputElement>("textbox", { name }).map(({ value }) => value);
const isDirty = () => screen.queryByText("Unsaved changes") !== null;
const message = () => screen.getByRole("alert").textContent;

it("saves the edited actors without stray spaces", async () => {
  await openActors();
  expect(values(/^Actor ID/)).toEqual(["sam", "alex"]);
  expect(button("Save Actors").disabled).toBe(true);

  click("Remove actor Alex");
  click("Add Actor");
  const [, newId] = screen.getAllByRole("textbox", { name: /^Actor ID/ });
  const [, newName] = screen.getAllByRole("textbox", { name: /^Display Name/ });
  fireEvent.change(newId, { target: { value: " kim " } });
  fireEvent.change(newName, { target: { value: " Kim " } });
  addEntry("Actor 2 advisory role", "reviewer");
  addEntry("Actor 2 advisory role", "owner");
  click("Remove owner");
  expect(isDirty()).toBe(true);

  click("Save Actors");
  expect(button("Saving…").disabled).toBe(true);
  await screen.findByText("Saved 2 local actors to actors.yaml.");
  expect(server.sent("PUT", "")).toEqual([
    {
      method: "PUT",
      url: "/api/icm/workspaces/demo/actors",
      body: {
        enforcement: "advisory_local",
        actors: [sam, { id: "kim", name: "Kim", roles: ["reviewer"], description: "" }],
      },
    },
  ]);
  expect(isDirty()).toBe(false);
  expect(values(/^Actor ID/)).toEqual(["sam", "kim"]);
});

it("names the first actor that cannot be saved", async () => {
  server.actors = [sam];
  await openActors();
  type(/^Actor ID/, "");
  click("Save Actors");
  expect(message()).toBe("Actor ID '(empty)' must start with an ASCII letter or digit and use only letters, digits, '-', or '_' (max 128 chars).");
  type(/^Actor ID/, "sam");
  type(/^Display Name/, " ");
  click("Save Actors");
  expect(message()).toBe("Actor 'sam' must have a non-empty display name.");

  // Adding an actor clears the message.
  type(/^Display Name/, "Sam");
  click("Add Actor");
  expect(screen.queryByRole("alert")).toBeNull();
  // Two IDs that differ only by a space are the same once saved.
  fireEvent.change(screen.getAllByRole("textbox", { name: /^Actor ID/ })[1], { target: { value: "sam " } });
  fireEvent.change(screen.getAllByRole("textbox", { name: /^Display Name/ })[1], { target: { value: "Other" } });
  click("Save Actors");
  expect(message()).toBe("Duplicate actor ID 'sam'.");
  expect(server.sent("PUT", "")).toHaveLength(0);
});

it("goes on when an ID is typed that somebody already has", async () => {
  await openActors();
  fireEvent.change(screen.getAllByRole("textbox", { name: /^Actor ID/ })[1], { target: { value: "sam" } });
  expect(values(/^Actor ID/)).toEqual(["sam", "sam"]);
  click(/Default actor$/);
  expect(screen.getAllByRole("option").map(({ textContent }) => textContent)).toEqual(["None", "Sam (sam)"]);
});

it("puts the actors back with Revert and keeps the edits when saving fails", async () => {
  server.actors = [sam];
  await openActors();
  type(/^Display Name/, "Samuel");
  server.intercept = (method) => (method === "PUT" ? failure("disk full") : undefined);
  click("Save Actors");
  await screen.findByText("disk full");
  expect(values(/^Display Name/)).toEqual(["Samuel"]);
  click("Revert");
  expect(values(/^Display Name/)).toEqual(["Sam"]);
  expect(screen.queryByText("disk full")).toBeNull();
  expect(isDirty()).toBe(false);
});

it("keeps the default actor in this browser", async () => {
  localStorage.setItem(STORAGE_KEY, "sam");
  await openActors();
  expect(button("Default Actor")).not.toBeNull();
  expect(button(/Default actor$/).textContent).toContain("Sam (sam)");

  click("Set Default");
  expect(localStorage.getItem(STORAGE_KEY)).toBe("alex");
  pick(/Default actor$/, "Sam (sam)");
  expect(localStorage.getItem(STORAGE_KEY)).toBe("sam");
  pick(/Default actor$/, "None");
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  expect(isDirty()).toBe(false);
  expect(server.requests.every(({ method }) => method === "GET")).toBe(true);
});

it("forgets the default actor when it is removed, or renamed and saved", async () => {
  localStorage.setItem(STORAGE_KEY, "sam");
  await openActors();
  click("Remove actor Alex");
  expect(localStorage.getItem(STORAGE_KEY)).toBe("sam");
  type(/^Actor ID/, "samuel");
  expect(localStorage.getItem(STORAGE_KEY)).toBe("sam");
  click("Save Actors");
  await screen.findByText("Saved 1 local actor to actors.yaml.");
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

  click("Set Default");
  expect(localStorage.getItem(STORAGE_KEY)).toBe("samuel");
  click("Remove actor Sam");
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  expect(screen.queryByText("No local actors defined")).not.toBeNull();
  click("Add First Actor");
  expect(values(/^Actor ID/)).toEqual([""]);
});

it("keeps unsaved actor edits while the other tab is shown", async () => {
  server.actors = [sam];
  await openActors();
  type(/^Display Name/, "Samuel");
  type("Actor 1 advisory role", "half typed");
  openTab(/^Context Policies/);
  expect(screen.queryByRole("textbox", { name: /^Display Name/ })).toBeNull();
  openTab(/^Participants/);
  expect(values(/^Display Name/)).toEqual(["Samuel"]);
  expect(field("Actor 1 advisory role").value).toBe("");
  expect(isDirty()).toBe(true);
  expect(server.sent("GET", "/actors")).toHaveLength(1);
});

it("shows why the actors did not load and tries again", async () => {
  server.intercept = (_method, url) => (url.includes("/actors") ? failure("bad yaml") : undefined);
  await openActors();
  expect(message()).toContain("bad yaml");
  server.intercept = () => undefined;
  click("Retry");
  await waitFor(() => expect(values(/^Actor ID/)).toEqual(["sam", "alex"]));
});
