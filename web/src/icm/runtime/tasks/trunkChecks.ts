import type { RunDetailDto, TrunkCheck, TrunkState } from "../../types";

const IN_SETTINGS = "in the workspace settings";

/** What has to happen before code with this check may be integrated, for workspaces that ask for a passing check. */
const TO_DO: Record<Exclude<TrunkCheck, "passed">, string> = {
  not_checked: "Run the check before integrating.",
  running: "Wait for the check before integrating.",
  failed: "The check has to pass before integrating.",
  outdated: "The code changed after its check. Run the check again before integrating.",
  no_command: `This workspace asks for a passing check, but the repository has no check command. Add one ${IN_SETTINGS}, or turn the requirement off there.`,
};

export const checkOf = (run: RunDetailDto, { repo }: TrunkState): TrunkCheck => run.trunk_checks[repo] ?? "not_checked";

/** Why a trunk cannot be integrated now, or null when it can. */
export function integrationBlocker(run: RunDetailDto, trunk: TrunkState): string | null {
  const check = checkOf(run, trunk);
  return run.requires_passing_check && check !== "passed" ? TO_DO[check] : null;
}

/** What the reader should know about the check beside its state, or null. */
export function checkAdvice(run: RunDetailDto, trunk: TrunkState): string | null {
  if (trunk.integrated) return null;
  const blocker = integrationBlocker(run, trunk);
  if (blocker || checkOf(run, trunk) !== "no_command") return blocker;
  return `ecplane cannot check this code: the repository has no check command. Add one ${IN_SETTINGS}.`;
}

export function canRunCheck(run: RunDetailDto, trunk: TrunkState): boolean {
  const check = checkOf(run, trunk);
  return !trunk.integrated && trunk.merged_tasks.length > 0 && check !== "running" && check !== "no_command";
}
