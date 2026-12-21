import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PullRequestState, PullRequestSummary } from "../types";
import {
  BranchIcon,
  ConflictIcon,
  DraftIcon,
  MergeIcon,
  PullRequestIcon,
  PullRequestLinks,
  pullRequestVisual,
} from "./PullRequestLinks";

afterEach(cleanup);

function makePullRequest(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    repo: "acme/app",
    number: 46,
    url: "https://github.com/acme/app/pull/46",
    title: "Add PR links",
    state: "open",
    conflict: false,
    ...overrides,
  };
}

const stateCases: Array<{
  label: string;
  state: PullRequestState;
  conflict: boolean;
  Icon: ComponentType<{ className?: string }>;
  tone: string;
}> = [
  {
    label: "merged",
    state: "merged",
    conflict: false,
    Icon: MergeIcon,
    tone: "text-status-purple-text",
  },
  {
    label: "merged with conflict flag",
    state: "merged",
    conflict: true,
    Icon: MergeIcon,
    tone: "text-status-purple-text",
  },
  {
    label: "closed",
    state: "closed",
    conflict: false,
    Icon: BranchIcon,
    tone: "text-foreground-icon-tertiary",
  },
  {
    label: "closed with conflict flag",
    state: "closed",
    conflict: true,
    Icon: BranchIcon,
    tone: "text-foreground-icon-tertiary",
  },
  {
    label: "conflicting draft",
    state: "draft",
    conflict: true,
    Icon: ConflictIcon,
    tone: "text-status-rose-text",
  },
  {
    label: "conflicting open",
    state: "open",
    conflict: true,
    Icon: ConflictIcon,
    tone: "text-status-rose-text",
  },
  {
    label: "draft",
    state: "draft",
    conflict: false,
    Icon: DraftIcon,
    tone: "text-foreground-icon-secondary",
  },
  {
    label: "open",
    state: "open",
    conflict: false,
    Icon: PullRequestIcon,
    tone: "text-notification-success-foreground",
  },
];

describe("pullRequestVisual", () => {
  it.each(stateCases)("maps $label to icon and tone", ({ state, conflict, Icon, tone }) => {
    const visual = pullRequestVisual({ state, conflict });
    expect(visual.Icon).toBe(Icon);
    expect(visual.tone).toBe(tone);
  });
});

describe("PullRequestLinks", () => {
  it("renders null when pullRequests is absent or empty", () => {
    const absent = render(<PullRequestLinks />);
    expect(absent.container.firstChild).toBeNull();

    const empty = render(<PullRequestLinks pullRequests={[]} />);
    expect(empty.container.firstChild).toBeNull();
  });

  it.each(stateCases)("renders $label icon and color class", ({ state, conflict, Icon, tone }) => {
    const { container } = render(
      <PullRequestLinks pullRequests={[makePullRequest({ state, conflict })]} />,
    );
    const link = container.querySelector("a");
    expect(link).not.toBeNull();
    expect(link?.className).toContain(tone);

    const svg = link?.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("16");
    expect(svg?.getAttribute("height")).toBe("16");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg?.getAttribute("fill")).toBe("currentColor");

    const expected = render(<Icon />).container.querySelector("svg");
    expect(svg?.innerHTML).toBe(expected?.innerHTML);
  });

  it("renders multiple PRs in array order inside one container", () => {
    const pullRequests = [
      makePullRequest({
        number: 52,
        state: "closed",
        url: "https://github.com/acme/app/pull/52",
      }),
      makePullRequest({
        number: 53,
        state: "open",
        url: "https://github.com/acme/app/pull/53",
      }),
    ];
    const { container } = render(<PullRequestLinks pullRequests={pullRequests} />);
    const wrapper = container.firstElementChild;
    expect(wrapper?.tagName).toBe("SPAN");
    expect(wrapper?.className).toBe("inline-flex shrink-0 items-center gap-1.5");

    const links = Array.from(container.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual(["#52", "#53"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      pullRequests[0].url,
      pullRequests[1].url,
    ]);
  });

  it("renders an external link with title and base classes", () => {
    const pr = makePullRequest({
      number: 46,
      url: "https://github.com/acme/app/pull/46",
      title: "Add PR links",
    });
    const { container } = render(<PullRequestLinks pullRequests={[pr]} />);
    const link = container.querySelector("a");

    expect(link?.getAttribute("href")).toBe(pr.url);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("title")).toBe(pr.title);
    expect(link?.className).toBe(
      "inline-flex items-center gap-1 font-mono text-caption-2-medium hover:underline text-notification-success-foreground",
    );
    expect(link?.textContent).toBe("#46");
  });

  it("stops click and keydown propagation without preventing defaults", () => {
    const parentClick = vi.fn();
    const parentKeyDown = vi.fn();
    const { container } = render(
      <div onClick={parentClick} onKeyDown={parentKeyDown}>
        <PullRequestLinks pullRequests={[makePullRequest()]} />
      </div>,
    );
    const link = container.querySelector("a");
    expect(link).not.toBeNull();

    expect(fireEvent.click(link!)).toBe(true);
    expect(parentClick).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(link!, { key: "Enter" })).toBe(true);
    expect(parentKeyDown).not.toHaveBeenCalled();
  });
});
