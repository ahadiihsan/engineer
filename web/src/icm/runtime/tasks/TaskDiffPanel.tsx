import { useCallback, useEffect, useState } from "react";
import * as icmApi from "../../api";
import { Lines } from "../../fields";
import type { ActorProfile, ManagedTask, NodeExecution, RunDetailDto, TaskDiffResponse } from "../../types";
import { ActionError, ActorFields, useActor, useRunAction } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import { immutableTaskStates } from "./taskModel";

function StructuredDiffView({ diffText, flush = false }: { diffText: string; flush?: boolean }) {
  const lines = diffText.split("\n");
  return (
    <div
      dir="ltr"
      className={cx(
        "overflow-auto rounded-card border border-line bg-ground font-mono text-caption font-normal",
        !flush && "max-h-96",
      )}
    >
      {lines.map((line, i) => {
        const cls = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")
          ? "bg-surface font-semibold text-ink px-3 py-0.5"
          : line.startsWith("@@")
            ? "bg-ink/2 text-ink px-3 py-0.5"
            : line.startsWith("+")
              ? "bg-ink/3 text-ink px-3"
              : line.startsWith("-")
                ? "bg-fail/4 text-fail px-3"
                : "text-ink-soft px-3";
        return <div key={i} className={`whitespace-pre ${cls}`}>{line || " "}</div>;
      })}
    </div>
  );
}

export function TaskDiffPanel({
  workspaceId,
  run,
  task,
  execution,
  actors,
  refresh,
  onClose,
}: {
  workspaceId: string;
  run: RunDetailDto;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
  task: ManagedTask;
  execution?: NodeExecution;
  onClose: () => void;
}) {
  const [diff, setDiff] = useState<TaskDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<unknown>(null);
  const [revising, setRevising] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const actor = useActor(workspaceId);
  const { id: runId, work_item_id } = run;
  const record = run.execution_state.tasks[task.meta.id];
  const taskId = task.meta.id;
  const load = useCallback(() => icmApi.getTaskDiff(workspaceId, runId, taskId, { work_item_id }), [workspaceId, runId, taskId, work_item_id]);

  async function loadLatest() {
    setLoading(true);
    setReadError(null);
    try {
      setDiff(await load());
    } catch (err) {
      setDiff(null);
      setReadError(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setReadError(null);
    setDiff(null);
    load().then(
      (result) => { if (active) { setDiff(result); setLoading(false); } },
      (err: unknown) => { if (active) { setReadError(err); setLoading(false); } },
    );
    return () => { active = false; };
  }, [load]);

  const action = useRunAction(async () => {
    await loadLatest();
    await refresh();
  });
  const violations = [...new Set([...(diff?.scope_violations ?? []), ...(record?.scope_violations ?? [])])];
  const current = diff && execution && record && diff.task_exec_attempt === record.task_exec_attempt
    && diff.executor_attempt === execution.attempt && record.executor_attempt === execution.attempt;
  const canMerge = current && ["awaiting_review", "conflict"].includes(record.status)
    && !immutableTaskStates.has(task.meta.status) && violations.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-3">
          <ActionError error={action.error ?? readError} busy={action.busy} refresh={() => void action.reload()} />
          {loading && <Spinner size="small" label="Loading task diff" />}
          {diff && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-compact font-normal">
                <span className="font-mono text-caption font-normal text-ink-soft">
                  {diff.task_branch} → {diff.trunk_branch}
                </span>
                <span className="tabular-nums">
                  {diff.files_changed} files · <span className="text-ink">+{diff.additions}</span>{" "}
                  <span className="text-fail">−{diff.deletions}</span>
                </span>
                <Tag>Task exec {diff.task_exec_attempt}</Tag>
                <Tag>Node attempt {diff.executor_attempt}</Tag>
              </div>
              {!current && (
                <p className="text-compact font-normal text-ink">
                  This diff does not match the current execution. Refresh before merging.
                </p>
              )}
              {diff.changed_files.length > 0 && (
                <ul className="flex flex-col gap-1 border-t border-line pt-2.5 text-caption font-normal font-mono text-ink-soft">
                  {diff.changed_files.map((path) => (
                    <li className="break-all" key={path}>{path}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {!!violations.length && (
            <div role="alert" className="flex flex-col gap-2 rounded-card bg-fail/8 p-3 text-fail">
              <h3 className="text-label">Scope Violations Block Merge</h3>
              <ul className="list-disc ps-5 text-compact font-normal">
                {violations.map((path) => <li key={path} className="break-all">{path}</li>)}
              </ul>
            </div>
          )}
          {diff?.diff_text && <StructuredDiffView diffText={diff.diff_text} flush />}
          {!!task.meta.scope_exceptions.length && (
            <section className="flex flex-col gap-1.5 border-t border-line pt-3">
              <h3 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">Recorded Scope Revisions</h3>
              {task.meta.scope_exceptions.map((entry, index) => (
                <div key={index} className="text-caption font-normal text-ink-soft">
                  {entry.actor_id} ({entry.actor_role}) · {entry.reason} · {entry.added_paths.join(", ")}
                </div>
              ))}
            </section>
          )}
          <div className="border-t border-line pt-3">
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-2.5">
        <Button variant="secondary" size="small" isDisabled={loading || action.busy} onPress={() => void loadLatest()}>
          Refresh Diff
        </Button>
        {!!violations.length && (
          <Button
            variant="secondary"
            size="small"
            isDisabled={!current || immutableTaskStates.has(task.meta.status) || action.busy}
            onPress={() => { setPaths(violations); setReason(""); setRevising(true); }}
          >
            Revise Scope
          </Button>
        )}
        <Button
          variant="primary"
          size="small"
          isDisabled={!canMerge || loading || action.busy || !actor.actorId.trim() || !actor.role.trim()}
          onPress={async () => {
            if (!canMerge || !diff) return;
            const ok = await action.perform(() => icmApi.mergeTask(workspaceId, run.id, taskId, {
              expected_attempt: diff.executor_attempt,
              expected_task_exec_attempt: diff.task_exec_attempt,
              actor_id: actor.actorId.trim(),
              actor_role: actor.role.trim(),
            }, { work_item_id }));
            if (ok) onClose();
          }}
        >
          Merge
        </Button>
      </footer>

      {revising && (
        <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setRevising(false); }} size="small">
          <DialogHeader title="Revise Task Scope" description="Record a reason for each scope expansion. Repository target rules and hard exclusions still apply." />
          <DialogBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
            <div inert={action.busy}><Lines label="Paths to add" value={paths} onChange={setPaths} /></div>
            <TextField label="Reason" rows={3} size="small" value={reason} onChange={setReason} isDisabled={action.busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" isDisabled={action.busy} onPress={() => setRevising(false)}>Cancel</Button>
            <Button
              variant="primary"
              isDisabled={!current || action.busy || !reason.trim() || !actor.actorId.trim() || !actor.role.trim()
                || !paths.some((path) => path.trim())}
              onPress={async () => {
                if (!current || !diff) return;
                const ok = await action.perform(() => icmApi.reviseTaskScope(workspaceId, run.id, taskId, {
                  expected_attempt: diff.executor_attempt,
                  added_paths: paths.map((path) => path.trim()).filter(Boolean),
                  actor_id: actor.actorId.trim(),
                  actor_role: actor.role.trim(),
                  reason: reason.trim(),
                }, { work_item_id }));
                if (ok) setRevising(false);
              }}
            >
              Apply Scope Revision
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </div>
  );
}
