import type { ActorProfile, NodeDef } from "../../types";

const DEFAULT_ROLE_SUGGESTIONS = ["pm", "tech_lead", "qa_lead"] as const;

export interface RoleMeta {
  actorCount: number;
  source: string;
}

/** Every role that could approve, with where it is known from. */
export function buildRoleCatalog(actors: ActorProfile[], nodes: NodeDef[]): Map<string, RoleMeta> {
  const map = new Map<string, RoleMeta>();
  const ensure = (role: string, source: string) => {
    const trimmed = role.trim();
    if (!trimmed) return;
    if (!map.has(trimmed)) {
      map.set(trimmed, { actorCount: 0, source });
    }
  };

  for (const actor of actors) {
    for (const role of actor.roles) {
      const trimmed = role.trim();
      if (!trimmed) continue;
      const entry = map.get(trimmed) ?? { actorCount: 0, source: "Actor directory" };
      entry.actorCount += 1;
      map.set(trimmed, entry);
    }
  }
  for (const node of nodes) {
    for (const role of node.governance.approver_roles) {
      ensure(role, "Used in workflow");
    }
  }
  for (const role of DEFAULT_ROLE_SUGGESTIONS) {
    ensure(role, "Common role");
  }
  return map;
}

/** Roles not picked yet: those that people hold first, then by name. */
export function listAvailableRoles(roleCatalog: Map<string, RoleMeta>, selected: ReadonlySet<string>): Array<[string, RoleMeta]> {
  return Array.from(roleCatalog.entries())
    .filter(([role]) => !selected.has(role))
    .sort(([a, ma], [b, mb]) => {
      if ((ma.actorCount > 0) !== (mb.actorCount > 0)) return ma.actorCount > 0 ? -1 : 1;
      return a.localeCompare(b);
    });
}
