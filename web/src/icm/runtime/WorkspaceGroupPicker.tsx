import { useEffect, useRef, useState } from "react";
import { RiArrowDownSLine, RiCheckboxBlankLine, RiCheckboxFill, RiFolder3Line } from "@remixicon/react";
import type { WorkspaceAssignmentDto } from "../types";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { workflowKey } from "./board/model";

export function WorkspaceGroupPicker({
  workspaces,
  selectedIds,
  activeWfKey,
  onToggle,
  onSwitchGroup,
}: {
  workspaces: WorkspaceAssignmentDto[];
  selectedIds: string[];
  activeWfKey: string | null;
  onToggle: (wsId: string) => void;
  onSwitchGroup: (wsId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = selectedIds.length === 0
    ? "Select workspaces"
    : selectedIds.length === 1
      ? selectedIds[0]
      : `${selectedIds.length} workspaces`;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-control bg-ground px-2.5 text-compact text-ink transition-colors duration-150 hover:bg-ink/6 active:bg-ink/6 outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        <RiFolder3Line aria-hidden className="size-4 text-ink-soft" />
        <span>{label}</span>
        <RiArrowDownSLine aria-hidden className="size-4 text-ink-soft" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute start-0 top-11 z-30 flex w-80 flex-col gap-1 rounded-card border border-line bg-surface p-1.5 shadow-float"
        >
          <p className="px-2.5 pt-1.5 pb-1 text-micro font-semibold uppercase tracking-wide text-ink-soft">
            Multi-select workspaces on same workflow
          </p>
          {workspaces.map((ws) => {
            const wsWfKey = workflowKey(ws.effective_workflow);
            const selected = selectedIds.includes(ws.workspace_id);
            const matchesGroup = !activeWfKey || wsWfKey === activeWfKey;
            const wfName = ws.effective_workflow?.name ?? "No workflow";

            return (
              <div
                key={ws.workspace_id}
                className={cx(
                  "flex items-center justify-between gap-2 rounded-control px-2 py-2 transition-colors duration-150",
                  selected ? "bg-ground" : "hover:bg-ground/60",
                )}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={!matchesGroup}
                  onClick={() => onToggle(ws.workspace_id)}
                  className={cx(
                    "flex min-w-0 flex-1 items-center gap-2.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ink",
                    matchesGroup ? "cursor-pointer" : "cursor-not-allowed opacity-55",
                  )}
                >
                  {selected ? (
                    <RiCheckboxFill aria-hidden className="size-4 shrink-0 text-ink" />
                  ) : (
                    <RiCheckboxBlankLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-compact font-semibold text-ink">{ws.workspace_id}</span>
                      {ws.uses_global && (
                        <Tag tone="outline" className="px-1.5 py-0">Global</Tag>
                      )}
                    </div>
                    <span className="block truncate text-caption font-normal text-ink-soft">
                      {wfName}
                    </span>
                  </div>
                </button>

                {!matchesGroup && (
                  <Button
                    size="tiny"
                    variant="secondary"
                    onPress={() => {
                      onSwitchGroup(ws.workspace_id);
                      setOpen(false);
                    }}
                  >
                    Switch
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
