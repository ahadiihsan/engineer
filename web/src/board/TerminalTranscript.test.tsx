// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TerminalTranscript, ranInTerminal } from "./TerminalTranscript";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const transcript = () => screen.getByLabelText("Transcript of sess-001").textContent;

test("shows what an old session printed as plain text", () => {
  render(<TerminalTranscript sessionId="sess-001" runner="deepseek" printed={"\u001b[32mall <b>good</b>\u001b[0m\r\n"} />);
  expect(transcript()).toBe("all <b>good</b>");
  expect(screen.getByText("read only")).toBeTruthy();
});

test("says when nothing was printed", () => {
  render(<TerminalTranscript sessionId="sess-001" runner="claude" printed="" />);
  expect(transcript()).toBe("(empty session log)");
});

test("shows the end of a long session, and says that it is the end", () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
  const printed = Array.from({ length: 6000 }, (_, i) => `line ${i + 1}`).join("\r\n");
  render(<TerminalTranscript sessionId="sess-001" runner="claude" printed={printed} />);
  const lines = transcript()!.split("\n");
  expect(lines[0]).toBe("(earlier output is not shown)");
  expect(lines[2]).toBe("line 1001");
  expect(lines.at(-1)).toBe("line 6000");
  expect(screen.getByLabelText("Transcript of sess-001").scrollTop).toBe(900);
});

test("the oldest chats are known by their file", () => {
  expect(ranInTerminal({ mode: "terminal", log_file: "sess-001.log" })).toBe(true);
  expect(ranInTerminal({ log_file: "sess-001.log" })).toBe(true);
  expect(ranInTerminal({ mode: "chat", log_file: "sess-002.chat.jsonl" })).toBe(false);
  expect(ranInTerminal({ mode: "terminal", log_file: "sess-003.chat.jsonl" })).toBe(false);
});
