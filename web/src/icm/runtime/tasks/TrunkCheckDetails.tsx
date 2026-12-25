import type { RunDetailDto, TrunkState } from "../../types";
import { checkAdvice, checkOf } from "./trunkChecks";

/** What the check of a trunk means for the reader, and what its command printed when it failed. */
export function TrunkCheckDetails({ run, trunk }: { run: RunDetailDto; trunk: TrunkState }) {
  const advice = checkAdvice(run, trunk);
  const hasFailed = !trunk.integrated && checkOf(run, trunk) === "failed";
  const output = hasFailed ? trunk.verification?.output : null;
  if (!advice && !output) return null;
  return (
    <div className="flex flex-col gap-2">
      {advice && <p className="text-caption font-normal text-ink-soft">{advice}</p>}
      {output && (
        <pre
          tabIndex={0}
          aria-label={`Check output of ${trunk.repo}`}
          className="max-h-48 overflow-auto whitespace-pre-wrap rounded-card border border-line bg-ground p-3 font-mono text-caption font-normal"
        >
          {output}
        </pre>
      )}
    </div>
  );
}
