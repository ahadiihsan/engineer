import { cx } from "@/ds/cx";
import type { NodeDef } from "../../types";
import { KindIcon, kindTileClass, nodeLabels, nodeSubtitles } from "../CustomNodes";

export function RouteNodePill({ node, fallbackId }: { node?: NodeDef; fallbackId: string }) {
  if (!node) {
    return (
      <span className="inline-flex min-w-0 items-center rounded-control border border-line bg-ground px-2.5 py-1.5 text-compact text-ink">
        <span className="truncate">{fallbackId}</span>
      </span>
    );
  }
  const kind = node.kind.type;
  const sub = kind === "task"
    ? node.profile === "execution" ? "Execution" : node.profile === "automation" ? "Automation" : "Cognitive"
    : nodeSubtitles[kind];

  return (
    <span className="inline-flex min-w-0 items-center gap-2 rounded-control border border-line bg-surface px-2.5 py-1.5">
      <span
        aria-hidden
        className={cx("grid size-6 shrink-0 place-items-center rounded-md", kindTileClass(kind, node.profile))}
      >
        <KindIcon kind={kind} profile={node.profile} className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-compact font-semibold leading-tight text-ink">
          {node.name || nodeLabels[kind]}
        </span>
        <span className="truncate text-micro font-normal text-ink-soft">
          {sub}
        </span>
      </span>
    </span>
  );
}
