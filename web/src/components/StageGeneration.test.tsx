import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { StageArtifactReveal, StageGeneration } from "./StageGeneration";

afterEach(cleanup);

describe("StageGeneration", () => {
  it("renders a full-panel status canvas with the stage artifact label", () => {
    render(<StageGeneration stage="design" theme="dark" />);

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Generating design…");
    expect(status.querySelector("canvas")).not.toBeNull();
  });

  it("switches status text to rendering when morph target text is provided", () => {
    render(
      <StageGeneration
        stage="spec"
        theme="light"
        targetText="# Specification\n\nRule 1"
      />,
    );

    expect(screen.getByRole("status").textContent).toContain("Rendering specification…");
  });
});

describe("StageArtifactReveal", () => {
  it("renders children directly when content already exists without generation", () => {
    render(
      <StageArtifactReveal
        stage="design"
        theme="dark"
        visitKey="ws:ITEM-1:design:design.md"
        generating={false}
        hasContent={true}
        targetText="# Design"
        emptyFallback={<div>Empty</div>}
      >
        <div>Rendered design</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByText("Rendered design")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("renders emptyFallback when idle with no content", () => {
    render(
      <StageArtifactReveal
        stage="brief"
        theme="light"
        visitKey="ws:ITEM-1:brief:brief.md"
        generating={false}
        hasContent={false}
        targetText=""
        emptyFallback={<div>No brief yet</div>}
      >
        <div>Brief body</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByText("No brief yet")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the ASCII StageGeneration canvas while generating and enters morph when content arrives", () => {
    const { rerender } = render(
      <StageArtifactReveal
        stage="design"
        theme="dark"
        visitKey="ws:ITEM-1:design:design.md"
        generating={true}
        hasContent={false}
        targetText=""
        emptyFallback={<div>No design yet</div>}
      >
        <div>Rendered design</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByRole("status").textContent).toContain("Generating design…");

    rerender(
      <StageArtifactReveal
        stage="design"
        theme="dark"
        visitKey="ws:ITEM-1:design:design.md"
        generating={false}
        hasContent={true}
        targetText="sequenceDiagram\n  A->>B: hello"
        emptyFallback={<div>No design yet</div>}
      >
        <div>Rendered design</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByText("Rendered design")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Rendering design…");
  });

  it("resets overlay immediately when switching visitKey", () => {
    const { rerender } = render(
      <StageArtifactReveal
        stage="design"
        theme="dark"
        visitKey="ws:ITEM-1:design:design.md"
        generating={true}
        hasContent={false}
        targetText=""
        emptyFallback={<div>No design yet</div>}
      >
        <div>Design A</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByRole("status")).toBeTruthy();

    rerender(
      <StageArtifactReveal
        stage="spec"
        theme="dark"
        visitKey="ws:ITEM-1:spec:spec.md"
        generating={false}
        hasContent={true}
        targetText="# Spec B"
        emptyFallback={<div>No spec yet</div>}
      >
        <div>Spec B</div>
      </StageArtifactReveal>,
    );

    expect(screen.getByText("Spec B")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
