// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PolicyLibraryView } from "./PolicyLibraryView";
import { addEntry, button, click, failure, field, openTab, pick, policy, startServer, type } from "./testServer";

let server: ReturnType<typeof startServer>;

const alpha = policy("alpha", {
  description: "First",
  mount: [{ kind: "workspace_file", path: "docs/a.md", resolution_mode: "live_with_hash_check" }],
  exclude: ["*.tmp"],
});
const beta = policy("beta", { scope: "global", description: "Second" });

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  server = startServer({ drafts: [alpha, beta] });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function open(workspaceId = "demo") {
  const view = render(<PolicyLibraryView workspaceId={workspaceId} />);
  await screen.findByRole("heading", { name: "Policy Details" });
  return view;
}

const editorTitle = () => screen.getByRole("heading", { level: 2, name: /name$|^Renamed/ }).textContent;
const isDirty = () => screen.queryByText("Unsaved changes") !== null;
const row = (name: RegExp) => screen.getByRole("button", { name });
const canPress = (name: string) => !button(name).disabled;

it("opens the first policy and loads the draft of the one that is picked", async () => {
  await open();
  expect(editorTitle()).toBe("alpha name");
  expect(row(/^alpha name/).getAttribute("aria-pressed")).toBe("true");
  expect(field("Workspace Path").value).toBe("docs/a.md");
  expect(server.requests.map(({ url }) => url)).toEqual([
    "/api/icm/policies?workspace=demo",
    "/api/icm/workspaces/demo/actors",
    "/api/icm/policies/workspace/alpha/draft?workspace=demo",
  ]);

  fireEvent.click(row(/^beta name/));
  expect(screen.queryByText("Loading draft…")).not.toBeNull();
  await waitFor(() => expect(editorTitle()).toBe("beta name"));
  expect(row(/^beta name/).getAttribute("aria-pressed")).toBe("true");
  expect(server.sent("GET", "/global/beta/draft")).toHaveLength(1);

  fireEvent.click(row(/^beta name/));
  expect(server.sent("GET", "/global/beta/draft")).toHaveLength(1);
});

it("filters the list by scope and by text", async () => {
  await open();
  fireEvent.click(screen.getByRole("radio", { name: "Global" }));
  expect(screen.queryByRole("button", { name: /^alpha name/ })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "All" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: " SECOND " } });
  expect(screen.queryByRole("button", { name: /^alpha name/ })).toBeNull();
  expect(row(/^beta name/)).not.toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
  expect(screen.queryByText("No policies match this filter")).not.toBeNull();
});

it("saves every edited part of the draft", async () => {
  await open();
  expect(isDirty()).toBe(false);
  expect(canPress("Save Draft")).toBe(false);

  type("Name", "Renamed");
  type("Description", "New words");
  type("Workspace Path", "docs/b.md");
  pick(/Mounted Sources \(mount\) source 1 kind/, "RepoFile");
  type("Repository", "backend");
  click("Add Reference Source");
  type("Workspace Path", "docs/ref.md");
  fireEvent.click(within(screen.getByRole("radiogroup", { name: /Reference Sources.*source 1 resolution mode/ })).getByRole("radio", { name: "CapturedCopy" }));
  addEntry("Add soft exclusion pattern", "  dist/** ");
  addEntry("Add soft exclusion pattern", "dist/**");
  click("Remove *.tmp");
  addEntry("Add hard exclusion pattern", ".env");
  addEntry("Add instruction constraint", "Be careful");
  click("Add Target Rule");
  fireEvent.change(screen.getAllByRole("textbox", { name: "Repository" })[1], { target: { value: "web" } });
  fireEvent.click(screen.getByRole("radio", { name: "read_write" }));
  addEntry("Target rule 1 allowed path", "src/**");
  addEntry("Target rule 1 excluded path", "src/generated/**");
  expect(isDirty()).toBe(true);

  click("Save Draft");
  expect(button("Saving…").disabled).toBe(true);
  expect(field("Name").disabled).toBe(true);
  await screen.findByText("Saved draft for workspace:alpha.");
  expect(server.sent("PUT", "")).toEqual([
    {
      method: "PUT",
      url: "/api/icm/policies/workspace/alpha/draft?workspace=demo",
      body: {
        ...alpha,
        name: "Renamed",
        description: "New words",
        mount: [{ kind: "repo_file", repo: "backend", path: "docs/b.md", resolution_mode: "live_with_hash_check" }],
        reference: [{ kind: "workspace_file", path: "docs/ref.md", resolution_mode: "captured_copy" }],
        exclude: ["dist/**"],
        hard_exclude: [".env"],
        targets: [{ repo: "web", mode: "read_write", allowed_paths: ["src/**"], excluded_paths: ["src/generated/**"] }],
        instruction_constraints: ["Be careful"],
      },
    },
  ]);
  await waitFor(() => expect(row(/^Renamed/)).not.toBeNull());
  expect(isDirty()).toBe(false);

  click("Dismiss message");
  expect(screen.queryByText(/Saved draft for/)).toBeNull();
});

it("removes sources and target rules", async () => {
  await open();
  click("Add Target Rule");
  click("Add Target Rule");
  type("Target rule 2 allowed path", "half typed");
  click("Remove target rule 1");
  expect(field("Target rule 1 allowed path").value).toBe("half typed");
  click("Remove target rule 1");
  click("Remove Mounted Sources (mount) source 1");
  expect(screen.queryByText("No mounted sources configured.")).not.toBeNull();
  expect(screen.queryByText("No repository target access rules configured.")).not.toBeNull();
});

it("puts the draft back with Revert", async () => {
  await open();
  type("Name", "Renamed");
  type("Workspace Path", "other.md");
  click("Revert");
  expect(field("Name").value).toBe("alpha name");
  expect(field("Workspace Path").value).toBe("docs/a.md");
  expect(isDirty()).toBe(false);
  expect(server.sent("PUT", "")).toHaveLength(0);
});

it("does not save or publish without a name, and keeps the edits when saving fails", async () => {
  await open();
  type("Name", " ");
  click("Save Draft");
  expect(screen.getByRole("alert").textContent).toBe("Policy name is required.");
  click("Dismiss message");
  click("Publish New Version");
  expect(screen.getByRole("alert").textContent).toBe("Policy name is required.");
  expect(server.requests.every(({ method }) => method === "GET")).toBe(true);

  type("Name", "Renamed");
  server.intercept = (method) => (method === "PUT" ? failure("disk full") : undefined);
  click("Save Draft");
  await screen.findByText("disk full");
  expect(field("Name").value).toBe("Renamed");
  expect(isDirty()).toBe(true);
});

it("publishes the draft, and saves it first when it was edited", async () => {
  await open();
  click("Publish New Version");
  await screen.findByText("Published immutable version v1.");
  await screen.findByText("latest v1");
  expect(server.sent("PUT", "")).toHaveLength(0);
  expect(server.sent("POST", "")).toEqual([
    { method: "POST", url: "/api/icm/policies/workspace/alpha/publish?workspace=demo", body: undefined },
  ]);

  await waitFor(() => expect(canPress("Publish New Version")).toBe(true));
  type("Name", "Renamed");
  click("Publish New Version");
  expect(button("Publishing…").disabled).toBe(true);
  await screen.findByText("Saved draft and published immutable version v2.");
  expect(server.requests.filter(({ method }) => method !== "GET").map(({ method }) => method)).toEqual(["POST", "PUT", "POST"]);
  expect(isDirty()).toBe(false);
});

it("shows why a draft or the list did not load and tries again", async () => {
  server.intercept = (_method, url) => (url.includes("/alpha/draft") ? failure("draft broken") : undefined);
  render(<PolicyLibraryView workspaceId="demo" />);
  await screen.findByText("draft broken");
  server.intercept = () => undefined;
  click("Retry");
  await screen.findByRole("heading", { name: "Policy Details" });

  server.intercept = (_method, url) => (url.startsWith("/api/icm/policies?") ? failure("list broken") : undefined);
  await waitFor(() => expect(canPress("Refresh")).toBe(true));
  click("Refresh");
  await screen.findByText("list broken");
  server.intercept = () => undefined;
  click("Retry");
  await waitFor(() => expect(row(/^alpha name/)).not.toBeNull());
});

it("ignores the draft of a policy that is no longer selected", async () => {
  let deliver = (_response: Response) => {};
  await open();
  server.intercept = (_method, url) =>
    url.includes("/beta/draft") ? new Promise((resolve) => { deliver = resolve; }) : undefined;
  fireEvent.click(row(/^beta name/));
  fireEvent.click(row(/^alpha name/));
  await waitFor(() => expect(editorTitle()).toBe("alpha name"));
  deliver(Response.json(beta));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(editorTitle()).toBe("alpha name");
});

it.each([
  ["saved", "Save Draft", /^Saved draft for workspace:alpha/],
  ["published", "Publish New Version", /^workspace:alpha: Saved draft and published immutable version v1/],
])("stays on the policy opened while another is still being %s", async (_, action, message) => {
  let answer = () => {};
  server.intercept = (method) => (method === "PUT"
    ? new Promise((resolve) => { answer = () => resolve(Response.json({ ...alpha, name: "Renamed" })); })
    : undefined);
  await open();
  type(/^Name/, "Renamed");
  click(action);
  fireEvent.click(row(/^beta name/));
  await waitFor(() => expect(editorTitle()).toBe("beta name"));
  answer();
  expect(await screen.findByText(message)).toBeTruthy();
  expect(editorTitle()).toBe("beta name");
  expect(row(/^beta name/).getAttribute("aria-pressed")).toBe("true");
});

it("shows what was saved when the policy was left and opened again meanwhile", async () => {
  let answer = () => {};
  server.intercept = (method) => (method === "PUT"
    ? new Promise((resolve) => { answer = () => resolve(Response.json({ ...alpha, name: "Renamed" })); })
    : undefined);
  await open();
  type(/^Name/, "Renamed");
  click("Save Draft");
  fireEvent.click(row(/^beta name/));
  await waitFor(() => expect(editorTitle()).toBe("beta name"));
  fireEvent.click(row(/^alpha name/));
  await waitFor(() => expect(editorTitle()).toBe("alpha name"));
  answer();
  await waitFor(() => expect(editorTitle()).toBe("Renamed"));
  expect(isDirty()).toBe(false);
});

it("shows a new policy although another draft is still on its way", async () => {
  let answer = () => {};
  await open();
  server.intercept = (method, url) => (method === "GET" && url.includes("/beta/draft")
    ? new Promise((resolve) => { answer = () => resolve(Response.json(beta)); })
    : undefined);
  fireEvent.click(row(/^beta name/));
  click("New Policy");
  type("Policy ID", "gamma");
  type(/^Name/, "gamma name");
  click("Create Draft");
  await screen.findByText("Created draft policy workspace:gamma.");
  expect(editorTitle()).toBe("gamma name");
  await act(async () => answer());
  expect(editorTitle()).toBe("gamma name");
});

it("says which policy failed when another was opened meanwhile", async () => {
  let answer = () => {};
  server.intercept = (method) => (method === "PUT" ? new Promise((resolve) => { answer = () => resolve(failure("disk full")); }) : undefined);
  await open();
  type(/^Name/, "Renamed");
  click("Save Draft");
  fireEvent.click(row(/^beta name/));
  await waitFor(() => expect(editorTitle()).toBe("beta name"));
  answer();
  expect(await screen.findByText(/^workspace:alpha: .*disk full/)).toBeTruthy();
});

it("creates a policy, selects it and clears the filters that would hide it", async () => {
  await open();
  fireEvent.click(screen.getByRole("radio", { name: "Global" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "beta" } });
  click("New Policy");
  type("Policy ID", "-bad");
  click("Create Draft");
  expect(screen.getByRole("alert").textContent).toContain("Policy ID must start with");
  type("Policy ID", " gamma ");
  click("Create Draft");
  expect(screen.getByRole("alert").textContent).toBe("Policy name is required.");

  fireEvent.change(screen.getAllByRole("textbox", { name: /^Name/ })[0], { target: { value: " gamma name " } });
  fireEvent.keyDown(field("Policy ID"), { key: "Escape" });
  expect(screen.queryByText("Create Policy Draft")).toBeNull();
  click("New Policy");
  expect(field("Policy ID").value).toBe(" gamma ");
  expect(screen.queryByRole("alert")).toBeNull();

  click("Create Draft");
  await screen.findByText("Created draft policy workspace:gamma.");
  expect(server.sent("POST", "")).toEqual([
    {
      method: "POST",
      url: "/api/icm/policies",
      body: { workspace: "demo", policy: { ...policy("gamma"), updated_at: undefined } },
    },
  ].map((request) => JSON.parse(JSON.stringify(request))));
  expect(editorTitle()).toBe("gamma name");
  await waitFor(() => expect(row(/^gamma name/).getAttribute("aria-pressed")).toBe("true"));
  expect(row(/^alpha name/)).not.toBeNull();
  expect(server.sent("GET", "/gamma/draft")).toHaveLength(0);

  click("New Policy");
  expect(field("Policy ID").value).toBe("");
});

it("keeps unsaved policy edits while the other tab is shown, but not a half typed entry", async () => {
  const { container } = await open();
  type("Name", "Renamed");
  type("Add soft exclusion pattern", "half typed");
  click("New Policy");
  type("Policy ID", "gamma");
  const scroller = container.querySelector(".px-6.py-5") as HTMLElement;
  scroller.scrollTop = 12;
  fireEvent.scroll(scroller);
  const fades = () => [...container.querySelectorAll<HTMLElement>("[aria-hidden].bg-linear-to-b")].map(({ style }) => style.opacity);
  expect(fades()).toEqual(["0", "0.5"]);

  openTab(/^Participants/);
  expect(screen.queryByRole("heading", { name: "Policy Details" })).toBeNull();
  openTab(/^Context Policies/);
  expect(field("Policy ID").value).toBe("gamma");
  expect(screen.getAllByRole<HTMLInputElement>("textbox", { name: /^Name/ }).map(({ value }) => value)).toEqual(["", "Renamed"]);
  expect(field("Add soft exclusion pattern").value).toBe("");
  expect(isDirty()).toBe(true);
  expect(fades()).toEqual(["0", "0.5"]);
  expect(server.sent("GET", "/draft")).toHaveLength(1);
});

it("reads the policies and actors again with Refresh and drops unsaved edits", async () => {
  await open();
  await waitFor(() => expect(canPress("Refresh")).toBe(true));
  type("Name", "Renamed");
  click("Refresh");
  await waitFor(() => expect(field("Name").value).toBe("alpha name"));
  expect(server.requests.slice(3).map(({ url }) => url).sort()).toEqual([
    "/api/icm/policies/workspace/alpha/draft?workspace=demo",
    "/api/icm/policies?workspace=demo",
    "/api/icm/workspaces/demo/actors",
  ]);
});

it("starts over when the workspace changes", async () => {
  const { rerender } = await open();
  type("Name", "Renamed");
  click("New Policy");
  server.requests.length = 0;
  rerender(<PolicyLibraryView workspaceId="other" />);
  await screen.findByRole("heading", { name: "Policy Details" });
  await waitFor(() => expect(field("Name").value).toBe("alpha name"));
  expect(screen.queryByText("Create Policy Draft")).toBeNull();
  expect(server.requests.map(({ url }) => url)).toEqual([
    "/api/icm/policies?workspace=other",
    "/api/icm/workspaces/other/actors",
    "/api/icm/policies/workspace/alpha/draft?workspace=other",
  ]);
});

it("works on the global library without a workspace", async () => {
  await open("");
  expect(server.requests.map(({ url }) => url)).toEqual([
    "/api/icm/policies?workspace=__global__",
    "/api/icm/policies/workspace/alpha/draft?workspace=__global__",
  ]);
  click("New Policy");
  expect(button(/Scope/).textContent).toContain("Global");
  openTab(/requires workspace/);
  expect(screen.queryByText("Participants & roles need a workspace")).not.toBeNull();
});

it("invites to pick or create a policy when there are none", async () => {
  server.drafts.clear();
  render(<PolicyLibraryView workspaceId="demo" />);
  await screen.findByText("No context policies yet");
  expect(screen.queryByText("Select a context policy")).not.toBeNull();
});
