// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Plugins, usePlugins } from "./Plugins";

function Panel({ mode = "light" }: { mode?: "light" | "dark" }) {
  return <Plugins registry={usePlugins(mode)} />;
}

const manifest = {
  id: "sample",
  name: "Sample",
  version: "1",
  permissions: { exec: true, network: [], secrets: ["token"] },
  contributes: {
    mcp: { command: ["node", "server.js"] },
    hooks: [],
    settings: [
      { key: "token", label: "Token", type: "secret" },
      { key: "count", label: "Count", type: "number" },
    ],
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("uses the standard controls for official plugins and follows both theme variants", async () => {
  const sql = {
    ...manifest,
    id: "sql",
    name: "SQL MCP",
    creator: "ecplane",
    contributes: { ...manifest.contributes, settings: [] },
  };
  const theme = {
    light: { "--color-text-primary": "#113355" },
    dark: { "--color-text-primary": "#aabbcc" },
  };
  vi.stubGlobal("fetch", async () =>
    Response.json({
      plugins: [{ manifest: sql, in_catalog: true, official: true, enabled: true, values: {} }],
      theme,
    }),
  );
  const view = render(<Panel />);
  fireEvent.click(await screen.findByRole("button", { name: /SQL MCP/ }));
  await screen.findByText("Official");
  expect(screen.getByText("Remove plugin")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Disable" })).toBeTruthy();
  const token = () => document.documentElement.style.getPropertyValue("--color-text-primary");
  await waitFor(() => expect(token()).toBe("#113355"));
  view.rerender(<Panel mode="dark" />);
  expect(token()).toBe("#aabbcc");
  view.unmount();
  expect(token()).toBe("");
});

it("only sends changed settings and requires confirmation for the reviewed digest", async () => {
  const changes: unknown[] = [];
  const entry = { manifest, digest: "reviewed", enabled: false, values: { token: true } };
  vi.stubGlobal("fetch", async (_: string, options?: RequestInit) => {
    if (options?.body) changes.push(JSON.parse(String(options.body)));
    return Response.json({ plugins: [entry] });
  });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  render(<Panel />);
  fireEvent.click(screen.getByRole("button", { name: "Installed" }));
  fireEvent.click(await screen.findByRole("button", { name: /Sample/ }));
  const enable = await screen.findByRole("button", { name: "Enable" });
  fireEvent.click(enable);
  expect(changes).toEqual([]);
  expect(confirm.mock.calls[0][0]).toContain("server.js");
  expect((screen.getByLabelText("Token") as HTMLInputElement).value).toBe("");
  fireEvent.change(screen.getByLabelText("Count"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await screen.findByText("Saved");
  fireEvent.click(enable);
  await waitFor(() =>
    expect(changes).toEqual([
      { action: "settings", id: "sample", digest: "reviewed", values: { count: 4 } },
      { action: "enable", id: "sample", digest: "reviewed" },
    ]),
  );
});

it("keeps browsing separate from management and preserves search when returning from details", async () => {
  const release = {
    manifest: { ...manifest, creator: "ecplane", summary: "A useful sample" },
    digest: "release",
    official: true,
  };
  const installed = { ...release, in_catalog: true, enabled: false, values: {} };
  const local = {
    manifest: { ...manifest, name: "Local only", id: "local" },
    digest: "local",
    values: {},
    enabled: true,
  };
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      expect(url).toBe("/api/plugins/catalog/sample");
      return Response.json({ plugins: [local, installed], available: [] });
    }
    return Response.json({ plugins: [local], available: [release] });
  });
  render(<Panel />);
  await screen.findByText("A useful sample");
  expect(screen.queryByText("Local only")).toBeNull();
  expect(screen.queryByText("Permissions and tools")).toBeNull();
  const search = screen.getByRole("textbox", { name: "Search plugins" });
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("No matching plugins")).toBeTruthy();
  fireEvent.change(search, { target: { value: "ecplane" } });
  fireEvent.click(screen.getByRole("button", { name: /Sample/ }));
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  await screen.findByRole("button", { name: "Enable" });
  fireEvent.click(screen.getByText("Back to Store"));
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("ecplane");
  expect(document.activeElement?.textContent).toContain("Sample");
  fireEvent.click(screen.getByRole("button", { name: "Installed" }));
  expect(screen.getByText("Local only")).toBeTruthy();
  expect(screen.getByText("Disabled")).toBeTruthy();
  expect(screen.queryByLabelText("Token")).toBeNull();
});

it("offers a route from an empty Installed view back to Store", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ plugins: [], available: [] }));
  render(<Panel />);
  fireEvent.click(screen.getByRole("button", { name: "Installed" }));
  fireEvent.click(await screen.findByRole("button", { name: "Browse Store" }));
  expect(screen.getByRole("button", { name: "Store" }).getAttribute("aria-pressed")).toBe("true");
});

it("reviews skill instructions without advertising an MCP command", async () => {
  const entry = {
    manifest: {
      ...manifest,
      permissions: { exec: false, network: [], secrets: [] },
      contributes: { skills: [{ path: "skills/story" }], hooks: [], settings: [] },
    },
    skills: [{ name: "story", description: "Write a short story." }],
    enabled: false,
    values: {},
  };
  vi.stubGlobal("fetch", async () => Response.json({ plugins: [entry] }));
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  render(<Panel />);
  fireEvent.click(screen.getByRole("button", { name: "Installed" }));
  fireEvent.click(await screen.findByRole("button", { name: /Sample/ }));
  expect(screen.getByText("Write a short story.")).toBeTruthy();
  expect(screen.queryByText("MCP tools")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Enable" }));
  expect(confirm.mock.calls[0][0]).toContain("run bundled scripts");
});

it("shows five skill previews, expands the list and toggles only the selected skill", async () => {
  const skills = Array.from({ length: 7 }, (_, i) => ({
    name: "sample-" + i,
    description: "Description " + i,
  }));
  const entry = {
    manifest: { ...manifest, contributes: { skills: [], hooks: [], settings: [] } },
    digest: "abc",
    enabled: true,
    skills,
    values: {},
  };
  const changes: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, options?: RequestInit) => {
    if (options?.body) changes.push(JSON.parse(String(options.body)));
    return Response.json({ plugins: [{ ...entry, disabled_skills: changes.length ? ["sample-2"] : [] }] });
  });
  render(<Panel />);
  fireEvent.click(screen.getByRole("button", { name: "Installed" }));
  fireEvent.click(await screen.findByRole("button", { name: /Sample/ }));
  expect(screen.queryByText("Description 6")).toBeNull();
  fireEvent.click(screen.getByText("See 2 more skills"));
  expect(screen.getByText("Description 6")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = screen.getByRole("switch", { name: "Sample 2" }) as HTMLInputElement;
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(false));
  expect(changes).toEqual([
    { action: "skill", id: "sample", digest: "abc", name: "sample-2", enabled: false },
  ]);
  expect((screen.getByRole("switch", { name: "Sample 1" }) as HTMLInputElement).checked).toBe(true);
});
