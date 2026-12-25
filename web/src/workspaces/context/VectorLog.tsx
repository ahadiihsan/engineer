import type { ReactNode } from "react";
import { cx } from "@/ds/cx";
import type { ContextResourcesResponse, VectorLogRun } from "../../types";
import { whenText } from "./resourceText";

const SHOWN_RUNS = 10;

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-card border border-line bg-ground px-3 py-2.5">
      <dt className="text-caption text-ink-soft">{label}</dt>
      <dd className="text-title tabular-nums text-ink">{value}</dd>
    </div>
  );
}

function Part({ title, emptyText, isEmpty, children }: { title: string; emptyText: string; isEmpty: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-caption text-ink-soft">{title}</h4>
      {isEmpty ? <p className="text-body text-ink-soft">{emptyText}</p> : <ul className="flex flex-col gap-1.5">{children}</ul>}
    </div>
  );
}

function Run({ run }: { run: VectorLogRun }) {
  const hasFailed = run.files_failed > 0 || Boolean(run.error);
  return (
    <li className="rounded-control border border-line px-2.5 py-1.5 text-caption font-normal text-ink-soft">
      <p className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink first-letter:uppercase">{run.action.replaceAll("_", " ")}</span>
        <span className={cx(hasFailed && "text-fail")}>{run.status}</span>
      </p>
      <p>{whenText(run.finished_at)}</p>
      <p>
        +{run.files_processed} synced · −{run.files_removed} removed · {run.chunks_written} chunks
        {run.files_failed > 0 && ` · ${run.files_failed} failed`}
      </p>
      {run.error && <p className="wrap-anywhere text-fail">{run.error}</p>}
    </li>
  );
}

type VectorLogProps = Pick<ContextResourcesResponse, "counts" | "entries" | "recent_runs" | "last_sync_at" | "last_sync_duration_ms">;

/** What was turned into vectors, and when. */
export function VectorLog({ counts, entries, recent_runs, last_sync_at, last_sync_duration_ms }: VectorLogProps) {
  const synced = entries.filter(({ status }) => status === "synced");
  return (
    <aside aria-label="Vector log" className="flex min-h-0 flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
      <div className="shrink-0 border-b border-line px-5 py-3">
        <h3 className="text-label text-ink">Vector log</h3>
        <p className="text-caption font-normal tabular-nums text-ink-soft">
          Last sync: {whenText(last_sync_at)}{last_sync_duration_ms !== null && ` (${last_sync_duration_ms} ms)`}
        </p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
        <dl className="grid grid-cols-2 gap-3">
          <Count label="Vectorized" value={counts.synced} />
          <Count label="Pending" value={counts.unindexed + counts.stale} />
        </dl>
        <Part title="Vectorized files" emptyText="No files synced yet." isEmpty={synced.length === 0}>
          {synced.map(({ id, display_name, chunk_count }) => (
            <li key={id} className="flex items-center justify-between gap-2 rounded-control bg-ground px-2.5 py-1.5 text-body text-ink">
              <span className="truncate">{display_name}</span>
              <span className="shrink-0 text-caption tabular-nums text-ink-soft">{chunk_count}c</span>
            </li>
          ))}
        </Part>
        <Part title="Recent runs" emptyText="No runs recorded yet." isEmpty={recent_runs.length === 0}>
          {recent_runs.slice(0, SHOWN_RUNS).map((run) => <Run key={`${run.started_at} ${run.action}`} run={run} />)}
        </Part>
      </div>
    </aside>
  );
}
