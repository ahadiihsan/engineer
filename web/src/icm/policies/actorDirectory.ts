import type { ActorProfile } from "../types";
import { SLUG_RE } from "./shared";

function defaultActorStorageKey(workspaceId: string): string {
  return `engineer.icm.defaultActor.${workspaceId}`;
}

export function readStoredDefaultActor(workspaceId: string): string | null {
  try {
    const val = window.localStorage.getItem(defaultActorStorageKey(workspaceId));
    return val && val.trim() ? val : null;
  } catch {
    return null;
  }
}

export function writeStoredDefaultActor(workspaceId: string, actorId: string | null): void {
  try {
    const key = defaultActorStorageKey(workspaceId);
    if (actorId && actorId.trim()) {
      window.localStorage.setItem(key, actorId.trim());
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

export function actorListComparableJson(actors: ActorProfile[]): string {
  return JSON.stringify(
    actors.map((a) => ({
      id: a.id,
      name: a.name,
      roles: a.roles,
      description: a.description,
    })),
  );
}

/** Actors to choose from. While an ID is typed it can be the same as another one for a moment. */
export function actorOptions(actors: ActorProfile[]): { id: string; label: string }[] {
  const labels = new Map<string, string>();
  for (const { id, name } of actors) {
    if (id.trim() && !labels.has(id)) labels.set(id, name.trim() ? `${name} (${id})` : id);
  }
  return [...labels].map(([id, label]) => ({ id, label }));
}

/** What is wrong with the first actor that cannot be saved, or null. */
export function validateActorProfiles(actors: ActorProfile[]): string | null {
  const seen = new Set<string>();
  for (const actor of actors) {
    const id = actor.id.trim();
    if (!SLUG_RE.test(id)) {
      return `Actor ID '${id || "(empty)"}' must start with an ASCII letter or digit and use only letters, digits, '-', or '_' (max 128 chars).`;
    }
    if (!actor.name.trim()) {
      return `Actor '${id}' must have a non-empty display name.`;
    }
    if (seen.has(id)) {
      return `Duplicate actor ID '${id}'.`;
    }
    seen.add(id);
  }
  return null;
}
