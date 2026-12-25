// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as icmApi from "../api";
import type { NodeDef, WorkflowDef } from "../types";
import { choose, press, stubBrowser, type } from "./testing/controls";
import { settleCanvas, stubCanvasLayout } from "./testing/canvasEnvironment";
import { makeEdge, makeNode, makeWorkflow } from "./testing/workflowFixture";
import { WorkflowEditor } from "./WorkflowEditor";

vi.mock("../api", async (original) => ({
  ...await original<typeof icmApi>(),
  listPolicies: vi.fn(),
  getActors: vi.fn(),
  getWorkspaceCatalog: vi.fn(),
  saveWorkflowDraft: vi.fn(),
  validateWorkflow: vi.fn(),
  publishWorkflow: vi.fn(),
}));

const api = vi.mocked(icmApi);

beforeEach(() => {
  stubBrowser();
  stubCanvasLayout();
  api.listPolicies.mockResolvedValue([]);
  api.getActors.mockResolvedValue({ enforcement: "advisory_local", actors: [] });
  api.getWorkspaceCatalog.mockRejectedValue(new Error("no catalog"));
  api.saveWorkflowDraft.mockImplementation(async (_workspace, _scope, _id, workflow) => workflow);
  api.validateWorkflow.mockResolvedValue({ valid: true, issues: [] });
  api.publishWorkflow.mockImplementation(async () => makeWorkflow({ version: 4 }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(workflow = makeWorkflow(), summary?: Parameters<typeof WorkflowEditor>[0]["summary"]) {
  const spies = { onBack: vi.fn(), onDirtyChange: vi.fn() };
  const view = render(<WorkflowEditor workspaceId="demo" initialWorkflow={workflow} summary={summary} {...spies} />);
  await settleCanvas();
  return { ...spies, ...view };
}

const canvasNode = (id: string) => {
  const node = document.querySelector(`.react-flow__node[data-id="${id}"]`);
  if (!node) throw new Error(`No node ${id} on the canvas`);
  return node;
};
const nodeIds = () => [...document.querySelectorAll(".react-flow__node")].map((node) => node.getAttribute("data-id"));
const edgeIds = () => [...document.querySelectorAll(".react-flow__edge")].map((edge) => edge.getAttribute("data-id"));
const columns = () => screen.getAllByRole("button", { name: /^Add node to / }).map((button) => button.title.replace("Add node to ", ""));
const inspector = () => screen.queryByRole("complementary", { name: "Node inspector" });
const isDisabled = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name }).disabled;

/** Saves and returns what was sent. */
async function save(): Promise<WorkflowDef> {
  press("Save draft");
  await screen.findByText("Saved");
  return api.saveWorkflowDraft.mock.lastCall![3];
}

function select(id: string) {
  fireEvent.click(canvasNode(id));
}

/** The drag library reads `view`, which jsdom does not let an event be made with. */
function mouse(target: Element | Document, name: "mouseDown" | "mouseMove" | "mouseUp", clientX: number, clientY: number) {
  const event = createEvent[name](target, { button: 0, clientX, clientY });
  Object.defineProperty(event, "view", { value: window });
  fireEvent(target, event);
}

function dragBy(node: Element, x: number, y: number) {
  mouse(node, "mouseDown", 100, 300);
  // The first small move only starts the drag.
  mouse(document, "mouseMove", 110, 300);
  mouse(document, "mouseMove", 110 + x, 300 + y);
  mouse(document, "mouseUp", 110 + x, 300 + y);
}

describe("drawing a workflow", () => {
  it("shows its nodes, edges and columns", async () => {
    await open();
    expect(nodeIds()).toEqual(["start", "plan", "review", "route", "fork", "api", "checks", "merge", "end"]);
    expect(edgeIds()).toHaveLength(11);
    expect(columns()).toEqual(["Discovery", "Build"]);
    expect(screen.getByText("demo · v3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish v4" })).toBeTruthy();
  });

  it("opens and closes the empty column", async () => {
    await open();
    press("Expand No group (0)");
    expect(columns()).toEqual(["No group", "Discovery", "Build"]);
    press("Collapse No group");
    expect(columns()).toEqual(["Discovery", "Build"]);
  });

  it("offers a Start node to an empty workflow", async () => {
    await open(makeWorkflow({ nodes: [], edges: [] }));
    press("Add Start node");
    expect(nodeIds()).toEqual([expect.stringMatching(/^start-/)]);
    expect(inspector()).toBeTruthy();
  });

  it("says when policies or actors could not load", async () => {
    api.listPolicies.mockRejectedValue(new Error("policies are down"));
    await open();
    expect(screen.getByRole("alert").textContent).toBe("Error: policies are down");
    press("Dismiss error");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("saving", () => {
  it("tracks unsaved edits of a node until they are saved", async () => {
    const { onDirtyChange, unmount } = await open();
    expect(isDisabled("Save draft")).toBe(true);
    select("plan");
    type("Name", "Draft the plan");
    expect(screen.getByText("Unsaved")).toBeTruthy();
    expect(onDirtyChange.mock.calls).toEqual([[false], [true]]);

    const saved = await save();
    expect(saved.nodes.find(({ id }) => id === "plan")).toEqual({
      ...makeWorkflow().nodes[1], name: "Draft the plan",
    } satisfies NodeDef);
    expect(api.saveWorkflowDraft).toHaveBeenCalledExactlyOnceWith("demo", "workspace", "delivery", saved);
    expect(screen.queryByText("Unsaved")).toBeNull();
    expect(isDisabled("Save draft")).toBe(true);
    unmount();
    expect(onDirtyChange.mock.calls).toEqual([[false], [true], [false], [false]]);
  });

  it("stops the page from closing only while there are unsaved edits", async () => {
    await open();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    select("plan");
    type("Name", "x");
    expect(leave()).toBe(true);
    await save();
    expect(leave()).toBe(false);
  });

  it("keeps the edits when saving fails", async () => {
    api.saveWorkflowDraft.mockRejectedValue(new Error("disk full"));
    await open();
    select("plan");
    type("Name", "x");
    press("Save draft");
    expect((await screen.findByRole("alert")).textContent).toBe("disk full");
    expect(screen.getByText("Unsaved")).toBeTruthy();
  });

  it("asks before leaving with unsaved edits", async () => {
    const { onBack } = await open();
    const back = () => fireEvent.click(screen.getAllByRole("button", { name: "Back to workflows" })[1]);
    back();
    expect(onBack).toHaveBeenCalledOnce();
    select("plan");
    type("Name", "x");
    back();
    expect(onBack).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("validates, saves and publishes in that order", async () => {
    await open();
    select("plan");
    type("Name", "x");
    press("Publish v4");
    await screen.findByText("Published v4");
    const order = [api.validateWorkflow, api.saveWorkflowDraft, api.publishWorkflow].map((call) => call.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(screen.getByRole("button", { name: "Publish v5" })).toBeTruthy();
    expect(screen.queryByText("Unsaved")).toBeNull();
  });

  it("does not save again what is already a draft", async () => {
    await open();
    press("Publish v4");
    await screen.findByText("Published v4");
    expect(api.saveWorkflowDraft).not.toHaveBeenCalled();
  });
});

describe("validating", () => {
  const issues = [
    { severity: "error" as const, code: "a", node_id: "review", message: "Review is broken" },
    { severity: "warning" as const, code: "b", edge_id: "route-fork", message: "Odd edge" },
    { severity: "warning" as const, code: "c", message: "Just so you know" },
  ];

  it("lists issues that lead to their node or edge, and blocks publishing", async () => {
    api.validateWorkflow.mockResolvedValue({ valid: false, issues });
    await open();
    press("Validate");
    const panel = within(await screen.findByRole("region", { name: "Validation issues" }));
    expect(panel.getByRole("status").textContent).toBe("3 validation issues");
    expect(isDisabled("Publish v4")).toBe(true);
    fireEvent.click(panel.getByRole("button", { name: "Review is broken" }));
    expect(within(inspector()!).getByRole("heading", { name: "Review" })).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Odd edge" }));
    expect(await screen.findByRole("dialog", { name: "Edit connection" })).toBeTruthy();
  });

  it("folds the issues into a count, and drops them after an edit", async () => {
    api.validateWorkflow.mockResolvedValue({ valid: false, issues });
    await open();
    press("Validate");
    await screen.findByRole("region", { name: "Validation issues" });
    press("Dismiss validation issues");
    press("3");
    expect(screen.getByRole("region", { name: "Validation issues" })).toBeTruthy();
    select("plan");
    type("Name", "x");
    expect(screen.queryByRole("region", { name: "Validation issues" })).toBeNull();
    expect(isDisabled("Publish v4")).toBe(false);
  });
});

describe("nodes and edges", () => {
  it("adds a node to a column from the palette", async () => {
    await open();
    press("Add node to Discovery");
    const palette = within(screen.getByRole("dialog", { name: "Add to Discovery" }));
    fireEvent.click(palette.getByRole("button", { name: /^Work/ }));
    expect(screen.queryByRole("dialog", { name: "Add to Discovery" })).toBeNull();
    const saved = await save();
    expect(saved.nodes).toHaveLength(10);
    expect(saved.nodes[9]).toMatchObject({ kind: { type: "task" }, board_group: "Discovery", participant: { kind: "human" } });
    expect(saved.edges).toHaveLength(11);
  });

  it("adds a next step connected to the node it was opened from", async () => {
    await open();
    fireEvent.click(within(canvasNode("merge") as HTMLElement).getByRole("button", { hidden: true }));
    const palette = within(screen.getByRole("dialog", { name: "Add next step" }));
    expect(palette.getByText("Connects from Merge · Build")).toBeTruthy();
    fireEvent.click(palette.getByRole("button", { name: /^Join/ }));
    const saved = await save();
    const added = saved.nodes[9];
    expect(added).toMatchObject({ kind: { type: "join", policy: { mode: "all_activated" } }, board_group: "Build" });
    expect(saved.edges[11]).toMatchObject({ from: "merge", to: added.id, kind: "forward", priority: 0, is_default: false });
  });

  it("removes a node with its edges", async () => {
    await open();
    select("plan");
    press("Remove node");
    expect(inspector()).toBeNull();
    const saved = await save();
    expect(saved.nodes.some(({ id }) => id === "plan")).toBe(false);
    expect(saved.edges.some(({ from, to }) => from === "plan" || to === "plan")).toBe(false);
    expect(saved.edges).toHaveLength(8);
  });

  it("changes an edge's condition, then removes the edge", async () => {
    await open();
    select("route");
    fireEvent.click(screen.getByRole("tab", { name: /^Branches/ }));
    press(/^#1/);
    fireEvent.click(await screen.findByRole("radio", { name: /^Always/ }));
    press("Apply");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await save()).edges[5]).toMatchObject({ id: "route-fork", condition: null, priority: 2 });

    press(/^#1/);
    fireEvent.click(await screen.findByRole("button", { name: "Remove connection" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await save()).edges.some(({ id }) => id === "route-fork")).toBe(false);
  });

  it("opens an edge from the canvas", async () => {
    await open();
    fireEvent.click(document.querySelector('.react-flow__edge[data-id="plan-review"]')!);
    expect(await screen.findByRole("dialog", { name: "Edit connection" })).toBeTruthy();
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Unsaved")).toBeNull();
  });

  it("moves a dragged node, and puts it in the column it lands in", async () => {
    await open();
    dragBy(canvasNode("plan"), 700, 40);
    await settleCanvas();
    const moved = (await save()).nodes[1];
    expect(moved.board_group).toBe("Build");
    expect(moved.position_x).toBeGreaterThan(600);
  });

  it("closes the inspector on an empty part of the canvas", async () => {
    await open();
    select("plan");
    expect(inspector()).toBeTruthy();
    fireEvent.click(document.querySelector(".react-flow__pane")!);
    expect(inspector()).toBeNull();
  });
});

describe("columns", () => {
  const groups = (workflow: WorkflowDef) => Object.fromEntries(workflow.nodes.map((node) => [node.id, node.board_group]));

  it("adds one, without an unsaved change", async () => {
    await open();
    press("Add board column");
    expect(columns()).toEqual(["Discovery", "Build", "Stage 3"]);
    expect(screen.queryByText("Unsaved")).toBeNull();
  });

  it("renames one with its nodes, and refuses a taken name", async () => {
    await open();
    const rename = (from: string, to: string) => {
      fireEvent.click(screen.getByTitle(from));
      const input = screen.getByLabelText(`Rename column ${from}`);
      fireEvent.change(input, { target: { value: to } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    rename("Discovery", "Build");
    expect(screen.getByRole("alert").textContent).toBe('A column named "Build" already exists.');
    rename("Discovery", "No group");
    expect(screen.getByRole("alert").textContent).toBe('"No group" is reserved for ungrouped nodes.');
    rename("Discovery", "Explore");
    expect(columns()).toEqual(["Explore", "Build"]);
    expect(groups(await save())).toMatchObject({ start: null, plan: "Explore", review: "Explore", route: "Build" });
  });

  it("moves the nodes of a removed column to No group after asking", async () => {
    await open();
    press("Remove column Discovery");
    expect(screen.getByText(/^3 nodes will move to No group/)).toBeTruthy();
    press("Move to No group");
    expect(columns()).toEqual(["No group", "Build"]);
    expect(groups(await save())).toMatchObject({ plan: null, review: null, route: "Build" });
  });

  it("puts a node in a column made from the inspector", async () => {
    await open();
    select("plan");
    await choose(/Board column$/, "New column…");
    type("New column name", "Ship");
    press("Add");
    expect(groups(await save())).toMatchObject({ plan: "Ship" });
  });

  describe("with cards of their real height", () => {
    const stacked = () => makeWorkflow({
      nodes: [makeNode("a", { type: "task" }, { board_group: "One" }), makeNode("b", { type: "task" }, { board_group: "One", position_y: 200 })],
      edges: [makeEdge("a", "b")],
    });
    const gap = ({ nodes: [a, b] }: WorkflowDef) => b.position_y - a.position_y;
    const place = (id: string) => (canvasNode(id) as HTMLElement).style.transform;

    /** A selected card also shows who takes part, so it is taller. */
    function drawCards(height: number, selectedHeight = height) {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.textContent?.includes("Human") ? selectedHeight : height;
      });
    }

    it("leaves a tall card the room it takes", async () => {
      drawCards(300);
      await open(stacked());
      press("Auto-layout");
      expect(gap(await save())).toBeGreaterThan(300);
    });

    it("moves no card when one is selected", async () => {
      drawCards(60, 160);
      await open(stacked());
      press("Add board column");
      await settleCanvas();
      const before = place("b");
      select("a");
      await settleCanvas();
      expect(canvasNode("a").textContent).toContain("Human");
      expect(place("b")).toBe(before);
      press("Auto-layout");
      expect(gap(await save())).toBeLessThan(160);
    });
  });

  it("lays nodes out in their columns", async () => {
    await open(makeWorkflow({
      nodes: [makeNode("a", { type: "task" }, { board_group: "One", position_x: 5000 }), makeNode("b", { type: "task" }, { board_group: "Two", position_x: -400 })],
      edges: [],
    }));
    press("Auto-layout");
    const [a, b] = (await save()).nodes;
    expect(columns()).toEqual(["Two", "One"]);
    expect(b.position_x).toBeGreaterThanOrEqual(0);
    expect(b.position_x).toBeLessThan(600);
    expect(a.position_x).toBeGreaterThan(600);
    expect(a.position_x).toBeLessThan(1200);
  });
});
