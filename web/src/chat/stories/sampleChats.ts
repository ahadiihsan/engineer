import type { SessionRecord } from "../../types";

const chat = (id: string, title: string, change: Partial<SessionRecord> = {}): SessionRecord => ({
  id, title, stage: null, runner: "claude", created_at: "2026-12-22 10:04:00", status: "closed", log_file: "", ...change,
});

export const WORKING = chat("c1", "Why does checkout time out?", { status: "running", active_turn: true });
export const RUNNING = chat("c2", "Plan the receipts redesign", { status: "running", created_at: "2026-12-22 09:41:00" });
export const CLOSED = chat("c3", "Explain the discount rules in the cart service", { created_at: "2026-12-22 08:15:00" });
export const ARCHIVED = chat("c4", "Rename the discount field", { archived: true, created_at: "2026-12-21 16:20:00" });
export const CHATS = [WORKING, RUNNING, CLOSED, ARCHIVED];
