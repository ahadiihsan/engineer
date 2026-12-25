import { Chip } from "@/components/base/badges/chip";
import type { TrunkCheck } from "../types";

const CHECKS = {
  passed: { label: "Check passed", color: "lime" },
  failed: { label: "Check failed", color: "rose" },
  outdated: { label: "Check outdated", color: "orange" },
  not_checked: { label: "Not checked", color: "neutral" },
  no_command: { label: "No check command", color: "neutral" },
} as const satisfies Record<TrunkCheck, { label: string; color: string }>;

/** Says whether the code that would be integrated passed the repository's verification command. */
export function TrunkCheckChip({ check }: { check: TrunkCheck | undefined }) {
  const { label, color } = CHECKS[check ?? "not_checked"];
  return <Chip variant="caption" color={color}>{label}</Chip>;
}
