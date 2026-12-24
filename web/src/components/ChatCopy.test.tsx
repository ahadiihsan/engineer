import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatBlock, ChatCitation, ChatMessage } from "../types";
import { AgentChatView } from "./AgentChatView";

const citations: ChatCitation[] = [
  { id: 1, citation_marker: "[cite:aaaa-1]", kind: "resource", title: "Spec", resolvable: true },
  { id: 2, citation_marker: "[cite:bbbb]", kind: "code", title: "lib.rs", resolvable: false },
];
const writeText = vi.fn();

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  cleanup();
});

const message = (id: string, role: ChatMessage["role"], ...blocks: ChatBlock[]): ChatMessage => ({
  id,
  role,
  blocks,
  created_at: "",
});

function renderChat(messages: ChatMessage[], live = "") {
  const noop = () => {};
  return render(
    <AgentChatView
      workspace="w"
      itemId="i"
      sessionId="s"
      theme="light"
      messages={messages}
      pendingApprovals={[]}
      approvalLevel={"ask" as never}
      currentModel={null}
      availableModels={[]}
      activeTurn={Boolean(live)}
      liveThinking=""
      liveText={live}
      connected
      queuedPrompts={[]}
      onSendMessage={() => true}
      onAnswerApproval={noop}
      onChangeApprovalLevel={noop}
      onChangeModel={noop}
      onInterrupt={noop}
    />,
  );
}

function copySelection(start: Node, end: Node) {
  const range = document.createRange();
  range.setStart(start, 0);
  range.setEnd(end, end.childNodes.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const target = start as Element;
  const setData = vi.fn();
  const event = createEvent.copy(target, { clipboardData: { setData } });
  fireEvent(target, event);
  return { event, data: Object.fromEntries(setData.mock.calls) as Record<string, string> };
}

it("copies the markdown source without citation markers and confirms briefly", async () => {
  vi.useFakeTimers();
  renderChat([
    message("u", "user", { type: "text", text: "Hi" }),
    message("a", "assistant", {
      type: "text",
      text: "**Claim** [cite:aaaa-1] [cite:bbbb].\n\n```ts\nrun();\n```",
      citations,
    }),
  ]);
  const button = screen.getByTitle("Copy message");
  await act(async () => fireEvent.click(button));
  expect(writeText).toHaveBeenCalledWith("**Claim**.\n\n```ts\nrun();\n```");
  expect(button.textContent).toBe("Copied");
  act(() => vi.advanceTimersByTime(1800));
  expect(button.textContent).toBe("Copy");
});

it("does not claim success when the clipboard rejects", async () => {
  writeText.mockRejectedValue(new Error("denied"));
  renderChat([message("a", "assistant", { type: "text", text: "Claim" })]);
  await act(async () => fireEvent.click(screen.getByTitle("Copy message")));
  expect(screen.getByTitle("Copy message").textContent).toBe("Copy failed");
});

it("offers copy only on completed assistant text", () => {
  renderChat(
    [
      message("u", "user", { type: "text", text: "Hi" }),
      message("a", "assistant", { type: "text", text: "Done" }),
      message("s", "system", { type: "text", text: "Notice" }),
    ],
    "Still streaming",
  );
  expect(screen.getAllByTitle("Copy message")).toHaveLength(1);
});

it("keeps citation chips out of copied selections", () => {
  const { container } = renderChat([
    message("a", "assistant", {
      type: "text",
      text: "- **One** [cite:aaaa-1], [cite:bbbb].\n- Two",
      citations,
    }),
  ]);
  const list = container.querySelector(".rich-md ul")!;
  const { event, data } = copySelection(list, list);
  expect(event.defaultPrevented).toBe(true);
  expect(data["text/plain"].trim()).toBe("One.\nTwo");
  expect(data["text/html"]).toBe("<ul>\n<li><strong>One</strong>.</li>\n<li>Two</li>\n</ul>");
  expect(container.querySelectorAll("[data-citation-id]")).toHaveLength(2);
});

it("strips chips and copy buttons from selections spanning messages", () => {
  const { container } = renderChat([
    message("a", "assistant", { type: "text", text: "First [cite:aaaa-1].", citations }),
    message("b", "assistant", { type: "text", text: "Second" }),
  ]);
  const [first, second] = Array.from(container.querySelectorAll(".rich-md p"));
  const { data } = copySelection(first, second);
  expect(data["text/plain"].replace(/\s+/g, "")).toBe("First.Second");
});

it("leaves selections without citations to the browser", () => {
  const { container } = renderChat([message("a", "assistant", { type: "text", text: "Plain" })]);
  const paragraph = container.querySelector(".rich-md p")!;
  const { event, data } = copySelection(paragraph, paragraph);
  expect(event.defaultPrevented).toBe(false);
  expect(data).toEqual({});
});
