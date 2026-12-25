import type { EdgeDef } from "../../types";
import type { NodeBranchMeta } from "../CustomNodes";

/** Counts the forward connections of each node, which its card shows. */
export function getBranchMeta(edges: EdgeDef[]): Map<string, NodeBranchMeta> {
  const map = new Map<string, NodeBranchMeta>();
  const ensure = (id: string) => {
    let entry = map.get(id);
    if (!entry) {
      entry = { outgoingForward: 0, hasDefault: false, incomingForward: 0 };
      map.set(id, entry);
    }
    return entry;
  };
  for (const edge of edges) {
    if (edge.kind !== "forward") continue;
    const from = ensure(edge.from);
    from.outgoingForward += 1;
    if (edge.is_default) from.hasDefault = true;
    ensure(edge.to).incomingForward += 1;
  }
  return map;
}
