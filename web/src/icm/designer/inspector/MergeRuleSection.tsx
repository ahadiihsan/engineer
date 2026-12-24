import { Choice } from "../../fields";
import type { JoinPolicy } from "../../types";
import { NumberField } from "./NumberField";
import { Section } from "./Section";
import { SwitchWithTip } from "./SwitchWithTip";

export function MergeRuleSection({ join, incomingForwardCount, onChange: setJoin }: {
  join: JoinPolicy;
  incomingForwardCount: number;
  onChange: (policy: JoinPolicy) => void;
}) {
  return (
    <Section
      title="Merge rule"
      description="Choose how many incoming parallel branches must finish before continuing."
    >
      <Choice<JoinPolicy["mode"]>
        label="Join mode"
        tip="Controls how many incoming parallel branches must finish before continuing."
        value={join.mode}
        options={[
          ["all_activated", "All activated", "Waits for every parallel branch that was started."],
          ["any", "Any", "Continues as soon as the first branch finishes."],
          ["quorum", "Quorum", "Continues once at least N branches finish."],
        ]}
        onChange={(mode) => setJoin(mode === "quorum" ? { mode, count: 1 } : { mode })}
      />
      {join.mode === "quorum" && (
        <NumberField
          label="Quorum count"
          tip="Number of parallel branches that must finish before continuing."
          value={join.count}
          min={1}
          onChange={(count) => setJoin({ ...join, count })}
        />
      )}
      {join.mode !== "all_activated" && (
        <SwitchWithTip
          isSelected={!!join.cancel_remaining}
          onChange={(cancel_remaining) => setJoin({ ...join, cancel_remaining })}
          label="Cancel remaining"
          tip="Cancels branches that are still running once this join releases."
        />
      )}
      <p className="rounded-card border border-line bg-ground/65 px-3 py-2 text-caption font-normal text-ink-soft">
        {join.mode === "all_activated"
          ? `Waits for all started incoming branches${incomingForwardCount > 0 ? ` (currently ${incomingForwardCount} connected)` : ""} before moving forward.`
          : join.mode === "any"
            ? `Continues as soon as the first incoming branch finishes${join.cancel_remaining ? ", and cancels the rest." : "."}`
            : `Continues once ${join.count} ${join.count === 1 ? "branch finishes" : "branches finish"}${join.cancel_remaining ? ", and cancels the rest." : "."}`}
      </p>
    </Section>
  );
}
