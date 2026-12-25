import type { EdgeDef, NodeDef } from "../../types";

/** Every earlier step that leads to this one over forward connections, nearest first. */
export function getUpstreamNodes(nodeId: string, nodes: NodeDef[], edges: EdgeDef[]): NodeDef[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([nodeId]);
  const queue: string[] = [nodeId];
  const upstream: NodeDef[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.kind !== "forward" || edge.to !== current) continue;
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const source = byId.get(edge.from);
      if (source) {
        upstream.push(source);
        queue.push(source.id);
      }
    }
  }
  return upstream;
}
