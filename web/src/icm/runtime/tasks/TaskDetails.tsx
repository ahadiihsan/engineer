import { formatTimestamp, type TaskView } from "./taskModel";

/** Where a task came from, where it runs, and the scope it was given. */
export function TaskDetails({ view }: { view: TaskView }) {
  const { record, owner, originNode } = view;
  const { meta } = view.task;
  return (
    <section className="flex flex-col gap-2.5 border-t border-line px-4 py-3.5 sm:px-6">
      <h4 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">
        Details
      </h4>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-caption font-normal sm:grid-cols-[auto_1fr_auto_1fr]">
        <dt className="text-ink-soft">Origin</dt>
        <dd className="text-ink">
          {originNode?.name ?? meta.origin_node_id} (attempt {meta.origin_attempt}, epoch {meta.origin_epoch})
        </dd>
        <dt className="text-ink-soft">Executor</dt>
        <dd className="text-ink">{owner?.name ?? meta.executor_node_id ?? "Unassigned"}</dd>
        {meta.target_repo && (
          <>
            <dt className="text-ink-soft">Target repo</dt>
            <dd className="font-mono text-ink">{meta.target_repo}</dd>
          </>
        )}
        {record?.branch && (
          <>
            <dt className="text-ink-soft">Branch</dt>
            <dd className="break-all font-mono text-ink">{record.branch}</dd>
          </>
        )}
        {record && (
          <>
            <dt className="text-ink-soft">Exec attempt</dt>
            <dd className="tabular-nums text-ink">
              {record.task_exec_attempt} (node attempt {record.executor_attempt})
            </dd>
          </>
        )}
        <dt className="text-ink-soft">Created</dt>
        <dd className="tabular-nums text-ink">{formatTimestamp(meta.created_at)}</dd>
        <dt className="text-ink-soft">Updated</dt>
        <dd className="tabular-nums text-ink">{formatTimestamp(meta.updated_at)}</dd>
      </dl>
      {meta.target_paths.length > 0 && (
        <div className="flex flex-col gap-1 pt-1">
          <span className="text-caption font-normal text-ink-soft">Target paths</span>
          <div className="flex flex-wrap gap-1.5">
            {meta.target_paths.map((p) => (
              <span
                key={p}
                className="break-all rounded-md border border-line bg-ground px-2 py-0.5 font-mono text-micro font-normal text-ink"
              >
                {p}
              </span>
            ))}
          </div>
        </div>
      )}
      {meta.scope_exceptions.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-line pt-2.5 text-caption font-normal">
          <span className="font-semibold text-ink-soft">Scope revisions</span>
          {meta.scope_exceptions.map((entry, idx) => (
            <span key={idx} className="text-ink-soft">
              {entry.actor_id} ({entry.actor_role}) — {entry.reason} [{entry.added_paths.join(", ")}]
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
