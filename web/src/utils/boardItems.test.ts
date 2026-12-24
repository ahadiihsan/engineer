import { describe, expect, it } from "vitest";
import { hasOpenTickets } from "./boardItems";

const item = { id: "FEAT-1", workspace: "demo" };
const ticket = (status: "ready" | "in_progress" | "verification" | "done", workspace = "demo") => ({
  parent_id: "FEAT-1",
  workspace,
  status,
});

describe("hasOpenTickets", () => {
  it("is true while a ticket still needs work or a check", () => {
    expect(hasOpenTickets(item, [ticket("done"), ticket("verification")])).toBe(true);
  });

  it("is false once every ticket is done, so the item keeps a card until it is delivered", () => {
    expect(hasOpenTickets(item, [ticket("done"), ticket("done")])).toBe(false);
    expect(hasOpenTickets(item, [])).toBe(false);
  });

  it("does not count tickets of an item with the same id in another workspace", () => {
    expect(hasOpenTickets(item, [ticket("ready", "other")])).toBe(false);
  });
});
