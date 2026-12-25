import { Status, type State } from "@/ds/Status";
import type { TrunkCheck } from "../../types";

const CHECKS: Record<TrunkCheck, { label: string; state: State }> = {
  passed: { label: "Check passed", state: "done" },
  failed: { label: "Check failed", state: "failed" },
  outdated: { label: "Check outdated", state: "idle" },
  running: { label: "Checking…", state: "live" },
  not_checked: { label: "Not checked", state: "idle" },
  no_command: { label: "No check command", state: "idle" },
};

/** Says whether the code that would be integrated passed the repository's verification command. */
export function TrunkCheckStatus({ check }: { check: TrunkCheck | undefined }) {
  const { label, state } = CHECKS[check ?? "not_checked"];
  return <span role="status" className="inline-flex"><Status state={state}>{label}</Status></span>;
}
