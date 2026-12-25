import { expect, it } from "vitest";
import { carryDraft, closeDraft, discardDraft, openDraft, type StepDraft, writeDraft } from "./drafts";

const started = openDraft(1, "a.md", "saved")(undefined);
const written = writeDraft("a.md", "mine")(started);

it("starts from the saved text and keeps what is written when closed", () => {
  expect(started?.texts["a.md"].text).toBe("saved");
  const closed = closeDraft("a.md")(written);
  expect(closed?.openPath).toBeNull();
  expect(openDraft(1, "a.md", "saved")(closed)?.texts["a.md"].text).toBe("mine");
});

it("starts over when the document or the attempt is a different one", () => {
  expect(openDraft(1, "a.md", "newer")(written)?.texts["a.md"].text).toBe("newer");
  expect(openDraft(2, "a.md", "saved")(written)).toEqual({
    attempt: 2, openPath: "a.md", texts: { "a.md": { text: "saved", base: "saved" } },
  });
});

it("keeps the text of one document while another is edited or discarded", () => {
  const both = writeDraft("b.md", "other")(openDraft(1, "b.md", "")(written)) as StepDraft;
  expect(both.openPath).toBe("b.md");
  expect(discardDraft("b.md")(both)).toEqual({ attempt: 1, openPath: null, texts: { "a.md": { text: "mine", base: "saved" } } });
});

it("carries text into a new attempt that has nothing saved", () => {
  const carried = closeDraft("a.md")(carryDraft(2, "a.md", "mine")(written));
  expect(openDraft(2, "a.md", "")(carried)?.texts["a.md"].text).toBe("mine");
});

it("carries other unsaved text along, but not text that was saved", () => {
  const other = writeDraft("b.md", "other")(openDraft(1, "b.md", "")(started));
  expect(carryDraft(2, "a.md", "saved")(other)?.texts).toEqual({
    "a.md": { text: "saved", base: "" }, "b.md": { text: "other", base: "" },
  });
  expect(carryDraft(2, "b.md", "other")(other)?.texts).toEqual({ "b.md": { text: "other", base: "" } });
});

it("ignores writing to a document that is not open", () => {
  expect(writeDraft("a.md", "late")(undefined)).toBeUndefined();
  expect(discardDraft("a.md")(undefined)).toBeUndefined();
});
