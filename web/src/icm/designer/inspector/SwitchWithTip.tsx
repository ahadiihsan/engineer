import { Switch } from "@/ds/Switch";
import { InfoTip } from "../../fields";

export function SwitchWithTip({
  isSelected,
  onChange,
  label,
  tip,
  description,
}: {
  isSelected: boolean;
  onChange: (value: boolean) => void;
  label: string;
  tip?: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5">
        <Switch isSelected={isSelected} onChange={onChange}>
          {label}
        </Switch>
        {tip && <InfoTip text={tip} label={`About ${label}`} />}
      </div>
      {description && (
        <p className="ps-9 text-micro font-normal text-ink-soft">{description}</p>
      )}
    </div>
  );
}
