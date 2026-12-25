import type { SessionRecord } from "../types";

export const isIntake = (session: SessionRecord): boolean => session.purpose === "intake";

export function sessionTitle(session: SessionRecord): string {
  return session.title?.trim() || (isIntake(session) ? "PRD intake" : session.id);
}

/** The server sends "2026-12-22 10:00:00": the time is enough beside a title. */
export function startTime({ created_at }: SessionRecord): string {
  const [day, time] = created_at.split(" ");
  return time ? time.slice(0, 5) : day.slice(0, 10);
}
