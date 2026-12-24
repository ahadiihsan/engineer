import { Status } from "@/ds/Status";
import type { VectorLogRun } from "../../types";
import { whenText } from "./resourceText";

const SHOWN = 10;

/** What the last runs of the index did. */
export function IndexHistory({ runs, lastRun }: { runs: VectorLogRun[]; lastRun: string | null }) {
  return (
    <details className="rounded-card border border-line">
      <summary className="cursor-pointer rounded-card px-4 py-3 text-label text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink">
        Index history <span className="ms-1 text-caption font-normal text-ink-soft">Last run: {whenText(lastRun)}</span>
      </summary>
      <ul className="divide-y divide-line border-t border-line">
        {runs.length === 0 && <li className="px-4 py-3 text-body text-ink-soft">Nothing was indexed yet.</li>}
        {runs.slice(0, SHOWN).map((run) => {
          const hasFailed = run.files_failed > 0 || Boolean(run.error);
          return (
            <li key={`${run.started_at} ${run.action}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="min-w-40 flex-1 text-body text-ink">
                {run.files_processed} indexed, {run.files_removed} removed{run.files_failed > 0 && `, ${run.files_failed} failed`}
              </span>
              <span className="text-caption font-normal text-ink-soft">{whenText(run.finished_at)}</span>
              <Status state={hasFailed ? "failed" : "done"}>{hasFailed ? "Failed" : "Done"}</Status>
              {run.error && <span className="w-full wrap-anywhere text-caption text-fail">{run.error}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
