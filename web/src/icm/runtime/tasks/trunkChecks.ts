import type { RunDetailDto, RunExecutionState, TrunkCheck, TrunkState } from "../../types";

const IN_SETTINGS = "in the workspace settings";

/** What has to happen before code with this check may be integrated, for workspaces that ask for a passing check. */
const TO_DO: Record<Exclude<TrunkCheck, "passed">, string> = {
  not_checked: "Run the check before integrating.",
  running: "Wait for the check before integrating.",
  failed: "The check has to pass before integrating.",
  outdated: "The code or its check command changed since the check. Run the check again before integrating.",
  no_command: `This workspace asks for a passing check, but the repository has no check command. Add one ${IN_SETTINGS}, or turn the requirement off there.`,
};

export const checkOf = (run: RunDetailDto, { repo }: TrunkState): TrunkCheck => run.trunk_checks[repo] ?? "not_checked";

/** Whether merged work still has to reach the branch it was made for. */
export function hasCodeToIntegrate({ trunks }: RunExecutionState): boolean {
  return Object.values(trunks).some(({ integrated, merged_tasks }) => !integrated && merged_tasks.length > 0);
}

/** Why the code of a trunk cannot be integrated now, or null when it can or already is. */
export function integrationBlocker(run: RunDetailDto, trunk: TrunkState): string | null {
  if (trunk.integrated) return null;
  const check = checkOf(run, trunk);
  return run.requires_passing_check && check !== "passed" ? TO_DO[check] : null;
}

/** The id of the advice about a trunk, for the buttons it explains. */
export const adviceId = (run: RunDetailDto, { repo }: TrunkState) => `check-advice-${run.id}-${encodeURIComponent(repo)}`;

/** What the reader should know about the check beside its state, or null. */
export function checkAdvice(run: RunDetailDto, trunk: TrunkState): string | null {
  if (trunk.integrated) return null;
  const blocker = integrationBlocker(run, trunk);
  if (blocker || checkOf(run, trunk) !== "no_command") return blocker;
  return `ecplane cannot check this code: the repository has no check command. Add one ${IN_SETTINGS}.`;
}

export function canBeChecked(run: RunDetailDto, trunk: TrunkState): boolean {
  return !trunk.integrated && trunk.merged_tasks.length > 0 && checkOf(run, trunk) !== "no_command";
}
