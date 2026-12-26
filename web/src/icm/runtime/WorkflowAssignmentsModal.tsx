import { useEffect, useState } from "react";
import { RiAlertLine, RiErrorWarningLine, RiFlowChart, RiGlobalLine } from "@remixicon/react";
import * as icmApi from "../api";
import { isIcmApiError } from "../api";
import { Choice, readable } from "../fields";
import type { BlockingRunItem, WorkflowAssignmentsResponse, WorkflowSummary } from "../types";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Tag } from "@/ds/Tag";
import { parseWorkflowKey, workflowKey } from "./board/model";

export function WorkflowAssignmentsModal({
  assignments,
  onUpdated,
  onOpenDesigner,
  onClose,
}: {
  assignments: WorkflowAssignmentsResponse;
  onUpdated: (next: WorkflowAssignmentsResponse) => void;
  onOpenDesigner?: () => void;
  onClose: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [blockers, setBlockers] = useState<BlockingRunItem[]>([]);
  const [pendingGlobal, setPendingGlobal] = useState<string | null>(null);
  const [workspaceOptions, setWorkspaceOptions] = useState<Record<string, WorkflowSummary[]>>({});

  useEffect(() => {
    let active = true;
    Promise.all(
      assignments.workspaces.map(async (ws) => {
        try {
          const list = await icmApi.listWorkflows(ws.workspace_id);
          return [ws.workspace_id, list.filter((w) => w.versions.length > 0)] as const;
        } catch {
          return [ws.workspace_id, []] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setWorkspaceOptions(Object.fromEntries(entries));
    });
    return () => { active = false; };
  }, [assignments.workspaces]);

  async function applyGlobal(nextKey: string) {
    setBusyKey("global");
    setError("");
    setBlockers([]);
    try {
      const binding = parseWorkflowKey(nextKey);
      const next = await icmApi.setGlobalWorkflow(binding);
      onUpdated(next);
      setPendingGlobal(null);
    } catch (err) {
      if (isIcmApiError(err) && err.blockingItems?.length) {
        setError(err.message);
        setBlockers(err.blockingItems);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      setPendingGlobal(null);
    } finally {
      setBusyKey(null);
    }
  }

  async function applyWorkspace(workspaceId: string, nextKey: string) {
    setBusyKey(workspaceId);
    setError("");
    setBlockers([]);
    try {
      const binding = nextKey === "__global__" ? null : parseWorkflowKey(nextKey);
      const next = await icmApi.setWorkspaceWorkflow(workspaceId, binding);
      onUpdated(next);
    } catch (err) {
      if (isIcmApiError(err) && err.blockingItems?.length) {
        setError(err.message);
        setBlockers(err.blockingItems);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyKey(null);
    }
  }

  const currentGlobalKey = workflowKey(assignments.global_workflow);
  const globalInheritedCount = assignments.workspaces.filter((w) => w.uses_global).length;

  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !busyKey) onClose(); }} size="small">
      <DialogHeader
        title="Workflow assignments"
        description="Assign the single global workflow or override individual workspaces."
      />
      <DialogBody className="flex max-h-[70vh] flex-col gap-5 overflow-y-auto">
        {error && (
          <div className="flex flex-col gap-2 rounded-card border border-fail bg-fail/8 p-3.5 text-fail">
            <div className="flex items-start gap-2">
              <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-compact font-semibold">Workflow change blocked</p>
                <p className="mt-0.5 text-caption font-normal">{error}</p>
              </div>
            </div>
            {blockers.length > 0 && (
              <ul className="mt-1 flex flex-col gap-1.5 border-t border-fail/30 pt-2">
                {blockers.map((b) => (
                  <li key={`${b.workspace_id}:${b.run_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface/80 px-2.5 py-1.5 text-caption font-normal text-ink">
                    <div className="min-w-0">
                      <span className="font-mono text-ink-soft">{b.workspace_id}</span>
                      <span aria-hidden className="mx-1.5 text-ink-soft">·</span>
                      <span className="font-medium">{b.title}</span>
                    </div>
                    <Tag tone="strong">
                      {b.active_nodes.join(", ")}
                    </Tag>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Single Global Workflow */}
        <section className="flex flex-col gap-2.5 rounded-card border border-line bg-ground/60 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <RiGlobalLine aria-hidden className="size-4 text-ink-soft" />
                <h3 className="text-compact font-semibold text-ink">Global default workflow</h3>
              </div>
              <p className="mt-0.5 text-caption font-normal text-ink-soft">
                Applies to {globalInheritedCount} {globalInheritedCount === 1 ? "workspace" : "workspaces"} inheriting global. Only one workflow can be active globally.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Choice
                label="Active global workflow"
                value={pendingGlobal ?? currentGlobalKey}
                options={[
                  ["__none__", "None"],
                  ...assignments.global_options.map((wf): [string, string] => [
                    workflowKey(wf),
                    `${wf.name} (v${wf.latest_version})`,
                  ]),
                ]}
                onChange={(val) => setPendingGlobal(val === currentGlobalKey ? null : val)}
                disabled={Boolean(busyKey)}
              />
            </div>
            {pendingGlobal && pendingGlobal !== currentGlobalKey && (
              <Button
                size="small"
                variant="primary"
                isDisabled={Boolean(busyKey)}
                onPress={() => void applyGlobal(pendingGlobal)}
              >
                {busyKey === "global" ? "Changing…" : "Change global"}
              </Button>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-control border border-line bg-ink/6 px-3 py-2 text-caption font-normal text-ink">
            <RiAlertLine aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Changing the global workflow affects every workspace without an override. The change is blocked if any affected work item is not in <strong>Start</strong> or <strong>End</strong> state.
            </span>
          </div>
        </section>

        {/* Per-workspace override list */}
        <section className="flex flex-col gap-2">
          <h3 className="text-compact font-semibold text-ink">Workspaces</h3>
          <div className="flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
            {assignments.workspaces.map((ws) => {
              const options = workspaceOptions[ws.workspace_id] ?? [];
              const selectedVal = ws.uses_global ? "__global__" : workflowKey(ws.workflow_override);
              const blockerCount = ws.blocking_items.length;
              return (
                <div key={ws.workspace_id} className="flex flex-col gap-2.5 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-compact font-semibold text-ink">{ws.workspace_id}</span>
                      {blockerCount > 0 ? (
                        <Tag tone="strong" className="tabular-nums">
                          {blockerCount} in flight
                        </Tag>
                      ) : (
                        <Tag>Can switch</Tag>
                      )}
                    </div>
                    <p className="text-caption font-normal text-ink-soft">
                      {ws.uses_global
                        ? `Inherits global (${assignments.global_workflow?.name ?? "None"})`
                        : `Override: ${ws.effective_workflow?.name ?? ws.workflow_override?.id ?? "Unknown"}`}
                    </p>
                  </div>

                  <div className="w-full shrink-0 sm:w-56">
                    <Choice
                      label={`Workflow of ${ws.workspace_id}`}
                      isLabelHidden
                      value={selectedVal}
                      options={[
                        ["__global__", `Use global (${assignments.global_workflow?.name ?? "None"})`],
                        ...options.map((wf): [string, string] => [
                          workflowKey(wf),
                          `${wf.name} (${readable(wf.scope)})`,
                        ]),
                      ]}
                      onChange={(next) => {
                        if (next !== selectedVal) void applyWorkspace(ws.workspace_id, next);
                      }}
                      disabled={Boolean(busyKey)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </DialogBody>
      <DialogFooter className={onOpenDesigner ? "justify-between" : undefined}>
        {onOpenDesigner && (
          <Button
            variant="secondary"
            icon={RiFlowChart}
            isDisabled={Boolean(busyKey)}
            onPress={() => {
              onClose();
              onOpenDesigner();
            }}
          >
            Open Workflow Designer
          </Button>
        )}
        <Button variant="secondary" isDisabled={Boolean(busyKey)} onPress={onClose}>Done</Button>
      </DialogFooter>
    </DialogFrame>
  );
}
