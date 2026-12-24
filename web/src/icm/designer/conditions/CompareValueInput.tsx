import { RiCheckLine } from "@remixicon/react";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import { Choice } from "../../fields";
import type { ConditionOp } from "../../types";
import type { FieldSpec } from "./fieldSpecs";

/** A value to pick with one press instead of typing it. */
function ValueChip({ label, isActive, onPress }: { label: string; isActive: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      onClick={onPress}
        className={cx(
          "cursor-pointer rounded-full border px-2 py-0.5 text-micro transition-colors duration-150",
          isActive
            ? "border-ink bg-ink text-surface"
            : "border-line bg-surface text-ink-soft hover:border-ink/35 hover:text-ink",
        )}
      >
        {label}
      </button>
  );
}

function BooleanValueInput({ raw, onChange }: { raw: string; onChange: (nextRaw: string) => void }) {
  const isTrue = raw !== "false";
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-compact text-ink">Value</span>
      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Boolean value">
        {([
          ["true", "True (yes)"],
          ["false", "False (no)"],
        ] as const).map(([val, label]) => {
          const active = (val === "true") === isTrue;
          return (
            <button
              key={val}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(val)}
              className={cx(
                "flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-control border px-3 text-compact transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
                active
                  ? "border-ink bg-surface text-ink shadow-rest"
                  : "border-line bg-surface/60 text-ink-soft hover:border-ink/35 hover:text-ink",
              )}
            >
              {active && <RiCheckLine aria-hidden className="size-3.5 shrink-0" />}
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CompareValueInput({
  spec,
  op,
  raw,
  onChange,
}: {
  spec?: FieldSpec;
  op: ConditionOp;
  raw: string;
  onChange: (nextRaw: string) => void;
}) {
  if (op === "exists" || op === "not_exists") {
    return null;
  }

  const valueType = spec?.valueType ?? "custom";

  if (op === "in" || op === "not_in") {
    return (
      <div className="flex flex-col gap-1">
        <TextField
          label="Values (comma-separated)"
          size="small"
          placeholder={
            valueType === "enum"
              ? "e.g. approved, revision_requested"
              : valueType === "number"
                ? "e.g. 1, 2, 3"
                : "e.g. issue, bug"
          }
          value={raw}
          onChange={onChange}
        />
        {valueType === "enum" && spec?.options && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {spec.options.map(([val, label]) => {
              const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
              const active = list.includes(val);
              return (
                <ValueChip
                  key={val}
                  label={label}
                  isActive={active}
                  onPress={() => {
                    const next = active ? list.filter((item) => item !== val) : [...list, val];
                    onChange(next.join(", "));
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (valueType === "boolean") {
    return <BooleanValueInput raw={raw} onChange={onChange} />;
  }

  if (valueType === "enum" && spec?.options) {
    return (
      <Choice
        label="Value"
        value={spec.options.some(([k]) => k === raw) ? raw : spec.options[0][0]}
        options={spec.options}
        onChange={onChange}
      />
    );
  }

  if (valueType === "number") {
    return (
      <TextField
        label="Number value"
        size="small"
        type="number"
        placeholder={spec?.placeholder ?? "e.g. 1"}
        value={raw}
        onChange={onChange}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <TextField
        label="Value"
        size="small"
        placeholder={spec?.placeholder ?? "Enter value"}
        value={raw}
        onChange={onChange}
      />
      {spec?.suggestions && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <span className="me-0.5 text-micro font-normal text-ink-soft">Quick pick:</span>
          {spec.suggestions.map((suggestion) => {
            const active = raw.trim() === suggestion;
            return <ValueChip key={suggestion} label={suggestion} isActive={active} onPress={() => onChange(suggestion)} />;
          })}
        </div>
      )}
    </div>
  );
}
