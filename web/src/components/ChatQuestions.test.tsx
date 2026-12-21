import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatQuestions } from "./ChatQuestions";
import { transcriptActivity } from "../utils/chatActivity";
import type { ChatMessage } from "../types";

afterEach(cleanup);
const questions = [{ title: "Choose a framework?", options: ["React", "Vue", "Svelte"] }];

it("sends exactly one follow-up when the turn is idle", () => {
  const reply = vi.fn();
  const view = render(<ChatQuestions questions={questions} disabled onReply={reply} />);
  fireEvent.click(view.getByText("Vue"));
  fireEvent.click(view.getByText("Submit answer"));
  expect(reply).not.toHaveBeenCalled();
  view.rerender(<ChatQuestions questions={questions} disabled={false} onReply={reply} />);
  fireEvent.click(view.getByText("Submit answer"));
  expect(reply).toHaveBeenCalledWith("Vue");
  fireEvent.click(view.getByText("Sending…"));
  expect(reply).toHaveBeenCalledTimes(1);
});

it("accepts custom replies and requires an answer for each question", () => {
  const reply = vi.fn();
  const view = render(
    <ChatQuestions
      questions={[...questions, { title: "Why?", options: [] }]}
      disabled={false}
      onReply={reply}
    />,
  );
  fireEvent.change(view.getByRole("textbox", { name: "Choose a framework?" }), {
    target: { value: "Solid" },
  });
  fireEvent.click(view.getByText("Submit answer"));
  expect(reply).not.toHaveBeenCalled();
  fireEvent.change(view.getByRole("textbox", { name: "Why?" }), {
    target: { value: "Fine-grained reactivity" },
  });
  fireEvent.click(view.getByText("Submit answer"));
  expect(reply).toHaveBeenCalledWith("Choose a framework? — Solid\nWhy? — Fine-grained reactivity");
});

it("keeps unanswered cards on reconnect and closes them after a reply or runner switch", () => {
  const ask: ChatMessage = {
    id: "ask",
    role: "assistant",
    created_at: "",
    blocks: [{ type: "questions", questions, text: "Choose a framework?" }],
  };
  expect(transcriptActivity([ask]).pendingQuestions.has("ask")).toBe(true);
  for (const msg of [
    { ...ask, id: "reply", role: "user" as const, blocks: [] },
    { ...ask, id: "switch-1", role: "system" as const, blocks: [] },
  ]) {
    expect(transcriptActivity([ask, msg]).pendingQuestions.size).toBe(0);
  }
});
