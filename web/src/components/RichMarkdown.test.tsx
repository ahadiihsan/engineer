import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatCitation } from "../types";
import { RichMarkdown } from "./RichMarkdown";

afterEach(cleanup);

it("opens explicit citation targets without binding literal numbers or inline code", () => {
  const resource: ChatCitation = {
    id: 2,
    kind: "resource",
    title: "Delivery",
    resource_id: "res-delivery",
    citation_marker: "[cite:aaaa-1]",
    resolvable: true,
  };
  const code: ChatCitation = {
    id: 4,
    kind: "code",
    title: "/repo/src/lib.rs",
    path: "/repo/src/lib.rs",
    start_line: 9,
    end_line: 12,
    symbol: "deliver",
    citation_marker: "[cite:bbbb]",
    resolvable: true,
  };
  const open = vi.fn();
  const { container } = render(
    <RichMarkdown
      content={"Delivery [cite:aaaa-1]. Array index [2]. Code [cite:bbbb]. Literal `[cite:bbbb]`."}
      citations={[resource, code]}
      onOpenCitation={open}
    />,
  );

  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(container.textContent).toContain("Array index [2]");
  expect(container.querySelector("code")?.textContent).toBe("[cite:bbbb]");

  fireEvent.click(screen.getByRole("button", { name: "Citation 2: Delivery" }));
  fireEvent.click(screen.getByRole("button", { name: "Citation 4: /repo/src/lib.rs:9-12" }));
  expect(open.mock.calls).toEqual([[resource], [code]]);
});

it("does not load images from other sites, but links to them", () => {
  const { container } = render(
    <RichMarkdown
      content={[
        "![Chart](https://evil.example/pixel.png?data=secret)",
        '<img src="//evil.example/raw.png" onerror="alert(1)">',
        "![Screenshot](https://github.com/user-attachments/assets/abc)",
        "![Upload](/api/workspaces/demo/attachments/shot.png)",
      ].join("\n\n")}
    />,
  );

  const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
  expect(sources).toEqual([
    "https://github.com/user-attachments/assets/abc",
    "/api/workspaces/demo/attachments/shot.png",
  ]);
  const chart = screen.getByRole("link", { name: "Image not loaded: Chart (evil.example)" });
  expect(chart.getAttribute("href")).toBe("https://evil.example/pixel.png?data=secret");
  expect(screen.getByRole("link", { name: "Image not loaded (evil.example)" })).toBeTruthy();
});

it("does not load images through GitHub's proxy or the old image tag", () => {
  const { container } = render(
    <RichMarkdown
      content={'![Proxied](https://camo.githubusercontent.com/abc/def)\n\n<image src="https://evil.example/old.png">'}
    />,
  );

  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("link", { name: "Image not loaded: Proxied (camo.githubusercontent.com)" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Image not loaded (evil.example)" })).toBeTruthy();
});

it("keeps the link around an image that is not loaded", () => {
  render(<RichMarkdown content="[![Build](https://badges.example/build.svg)](https://ci.example/run)" />);

  const link = screen.getByRole("link", { name: "Image not loaded: Build (badges.example)" });
  expect(link.getAttribute("href")).toBe("https://ci.example/run");
});
