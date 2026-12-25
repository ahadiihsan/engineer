import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";

/** Names a new entry of a list right below that list. Enter adds it, Escape leaves. */
export function NewNameForm({ label, placeholder, value, error, onChange, onCommit, onCancel }: {
  label: string;
  placeholder: string;
  value: string;
  error: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-card border border-line bg-ground/65 p-2.5">
      <TextField
        autoFocus
        size="small"
        className="min-w-0 flex-1"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        error={error || undefined}
        onChange={onChange}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onCommit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <Button variant="primary" size="small" onPress={onCommit}>
        Add
      </Button>
      <Button size="small" variant="quiet" onPress={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
