import type { RunSessionSummary } from "../../api";
import { readable } from "../../fields";
import type { RunDetailDto } from "../../types";
import { Button } from "@/ds/Button";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import type { SessionFilter } from "./useSessionPane";

const FILTERS: ReadonlyArray<{ id: SessionFilter; label: string; empty: string }> = [
  { id: "stage", label: "This stage", empty: "No agent or Q&A sessions have been started for this stage yet." },
  { id: "active", label: "Active", empty: "No sessions are currently running." },
  { id: "all", label: "All", empty: "Start a session on any stage to view and resume transcripts here." },
];

/** The run's sessions, newest work and old transcripts alike. */
export function SessionHistory({ run, sessions, isLoading, filter, onFilterChange, current, isSelected, onPick }: {
  run: RunDetailDto;
  sessions: RunSessionSummary[];
  isLoading: boolean;
  filter: SessionFilter;
  onFilterChange: (filter: SessionFilter) => void;
  /** Returns to the selected step's own session, when it has one. */
  current: { label: string; onShow: () => void } | null;
  isSelected: (session: RunSessionSummary) => boolean;
  onPick: (session: RunSessionSummary) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => onFilterChange(id)}
              className={cx(
                "cursor-pointer rounded-md px-2.5 py-1 text-caption transition-colors",
                filter === id ? "bg-ink text-surface" : "bg-ground text-ink-soft hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {current && <Button size="tiny" variant="secondary" onPress={current.onShow}>{current.label}</Button>}
      </div>

      {isLoading ? (
        <div className="grid place-items-center py-8"><Spinner size="small" label="Loading sessions" /></div>
      ) : sessions.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-line-strong px-4 py-8 text-center">
          <p className="text-compact text-ink">No sessions recorded yet</p>
          <p className="max-w-xs text-caption font-normal text-ink-soft">
            {FILTERS.find(({ id }) => id === filter)?.empty}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {sessions.map((session) => (
            <li key={session.id}>
              <SessionRow
                session={session}
                stageName={run.workflow.nodes.find(({ id }) => id === session.node_id)?.name}
                isSelected={isSelected(session)}
                onPick={() => onPick(session)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SessionRow({ session, stageName, isSelected, onPick }: {
  session: RunSessionSummary;
  stageName: string | undefined;
  isSelected: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      className={cx(
        "flex w-full cursor-pointer flex-col gap-1 rounded-card border p-3 text-start transition-colors hover:border-ink/35",
        isSelected ? "border-ink bg-ground/70" : "border-line bg-surface",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-compact font-semibold text-ink">
          {session.title || stageName || session.node_id || session.id}
        </span>
        <Tag tone={session.is_active ? "soft" : "outline"} className="shrink-0">
          {session.is_active ? "Live" : readable(session.status)}
        </Tag>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-micro font-normal text-ink-soft">
        <span>{stageName ?? session.node_id ?? "Run"}</span>
        {session.attempt != null && <span>· Attempt {session.attempt}</span>}
        {session.task_id && <span>· Task {session.task_id}</span>}
        <span>· {session.runner}</span>
      </div>
    </button>
  );
}
