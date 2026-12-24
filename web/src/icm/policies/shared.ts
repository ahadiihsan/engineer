import { isIcmApiError } from "../api";

/** What an id may look like, for policies and for actors. */
export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** A list entry with a key of its own, so its row stays the same while its fields are edited. */
export interface KeyedItem<T> {
  key: string;
  value: T;
}

let nextClientKey = 1;
export function makeClientKey(prefix: string): string {
  const key = `${prefix}-${nextClientKey}`;
  nextClientKey += 1;
  return key;
}

export function errorMessage(err: unknown, fallback: string): string {
  if (isIcmApiError(err)) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}
