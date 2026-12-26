import { useCallback, useEffect, useId, useState } from "react";
import * as icmApi from "../../api";
import { Lines } from "../../fields";
import type { ActorProfile, ManagedTask, NodeExecution, RunDetailDto, TaskDiffResponse } from "../../types";
import { ActionError, ActorFields, rememberActor, useActor, useDialogAction, useRunAction } from "../runActions";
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
  const hintId = useId();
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
  // A refused merge leaves the changes on screen as they were read. New ones are asked for by the reader.
  }, refresh);
  const revision = useDialogAction(action);
  const violations = [...new Set([...(diff?.scope_violations ?? []), ...(record?.scope_violations ?? [])])];
  const current = diff && execution && record && diff.task_exec_attempt === record.task_exec_attempt
    && diff.executor_attempt === execution.attempt && record.executor_attempt === execution.attempt;
  const canMerge = current && ["awaiting_review", "conflict"].includes(record.status)
    && !immutableTaskStates.has(task.meta.status) && violations.length === 0;
  const isSettled = immutableTaskStates.has(task.meta.status) || record?.status === "merged";
  /** Why Merge is off, when nothing else on the page says it. */
  const mergeHint = !diff || !current || violations.length > 0 ? null
    : task.meta.status === "reconciliation_required" ? "Decide on the card of this task what happens to it first."
      : isSettled ? "These changes are settled."
      : !canMerge ? "You can merge once the agent hands in its work."
        : !actor.actorId.trim() || !actor.role.trim() ? "Enter your name and role to merge." : null;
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
                  {diff.files_changed} {diff.files_changed === 1 ? "file" : "files"} · <span className="text-ink">+{diff.additions}</span>{" "}
                  <span className="text-fail">−{diff.deletions}</span>
                </span>
                {diff.task_exec_attempt > 1 && <Tag>Attempt {diff.task_exec_attempt}</Tag>}
              </div>
              {!current && (
                <p className="text-compact font-normal text-ink">
                  The agent has worked on since. Refresh to see its latest changes before you merge.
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
              <h3 className="text-label">These files are outside the task, so it cannot be merged</h3>
              <ul className="list-disc ps-5 text-compact font-normal">
                {violations.map((path) => <li key={path} className="break-all">{path}</li>)}
              </ul>
            </div>
          )}
          {diff?.diff_text && <StructuredDiffView diffText={diff.diff_text} flush />}
          {!!task.meta.scope_exceptions.length && (
            <section className="flex flex-col gap-1.5 border-t border-line pt-3">
              <h3 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">Recorded scope changes</h3>
              {task.meta.scope_exceptions.map((entry, index) => (
                <div key={index} className="text-caption font-normal text-ink-soft">
                  {entry.actor_id} ({entry.actor_role}) · {entry.reason} · {entry.added_paths.join(", ")}
                </div>
              ))}
            </section>
          )}
          {!isSettled && (
            <div className="border-t border-line pt-3">
              <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
            </div>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-2.5">
        {mergeHint && <p id={hintId} className="me-auto text-caption font-normal text-pretty text-ink-soft">{mergeHint}</p>}
        <Button variant="secondary" size="small" isDisabled={loading || action.busy} onPress={() => void loadLatest()}>
          Refresh
        </Button>
        {!!violations.length && (
          <Button
            variant="secondary"
            size="small"
            isDisabled={!current || immutableTaskStates.has(task.meta.status) || action.busy}
            onPress={() => { setPaths(violations); setReason(""); setRevising(true); }}
          >
            Widen the scope
          </Button>
        )}
        <Button
          variant="primary"
          size="small"
          aria-describedby={mergeHint ? hintId : undefined}
          isDisabled={!canMerge || loading || action.busy || !actor.actorId.trim() || !actor.role.trim()}
          onPress={async () => {
            if (!canMerge || !diff) return;
            const ok = await action.perform(() => icmApi.mergeTask(workspaceId, run.id, taskId, {
              expected_attempt: diff.executor_attempt,
              expected_task_exec_attempt: diff.task_exec_attempt,
              actor_id: actor.actorId.trim(),
              actor_role: actor.role.trim(),
            }, { work_item_id }));
            if (!ok) return;
            rememberActor(workspaceId, actor.actorId.trim(), actor.role.trim());
            onClose();
          }}
        >
          Merge
        </Button>
      </footer>

      {revising && (
        <DialogFrame isOpen onOpenChange={(open) => { if (!open && !revision.busy) setRevising(false); }} size="small">
          <DialogHeader title="Widen the scope of this task" description="Say why the task may change these files too. Files that the repository rules exclude stay excluded." />
          <DialogBody className="flex flex-col gap-3">
            <ActionError error={revision.error} busy={revision.busy} refresh={() => void revision.reload()} />
            <ActorFields actors={actors} actor={actor} showRole disabled={revision.busy} />
            <div inert={revision.busy}><Lines label="Paths to add" value={paths} onChange={setPaths} /></div>
            <TextField label="Reason" rows={3} size="small" value={reason} onChange={setReason} isDisabled={revision.busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" isDisabled={revision.busy} onPress={() => setRevising(false)}>Cancel</Button>
            <Button
              variant="primary"
              isDisabled={!current || revision.busy || !reason.trim() || !actor.actorId.trim() || !actor.role.trim()
                || !paths.some((path) => path.trim())}
              onPress={async () => {
                if (!current || !diff) return;
                const ok = await revision.perform(() => icmApi.reviseTaskScope(workspaceId, run.id, taskId, {
                  expected_attempt: diff.executor_attempt,
                  added_paths: paths.map((path) => path.trim()).filter(Boolean),
                  actor_id: actor.actorId.trim(),
                  actor_role: actor.role.trim(),
                  reason: reason.trim(),
                }, { work_item_id }));
                if (ok) setRevising(false);
              }}
            >
              Widen the scope
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </div>
  );
}
