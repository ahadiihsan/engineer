import { TextField } from "@/ds/TextField";
import { TipLabel } from "../../fields";

export function NumberField({ label, tip, value, min, onChange }: {
  label: string; tip?: string; value: number; min: number; onChange: (value: number) => void;
}) {
  return (
    <TextField
      label={tip ? <TipLabel text={label} tip={tip} /> : label}
      size="small"
      type="number"
      value={String(value)}
      onChange={(text) => {
        const number = Number.parseInt(text, 10);
        if (Number.isFinite(number) && number >= min) onChange(number);
      }}
    />
  );
}
