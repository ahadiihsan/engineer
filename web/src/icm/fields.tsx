import type { ReactNode } from "react";
import { Button } from "@/components/base/buttons/button";
import { Select, SelectItem } from "@/components/base/select/select";
import { Textarea } from "@/components/base/textarea/textarea";

export function Choice<T extends string>({
  label, value, options, onChange, placeholder, disabled,
}: {
  label: string;
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      label={label}
      size="sm"
      className="min-w-0"
      triggerClassName="w-full"
      selectedKey={value}
      placeholder={placeholder}
      isDisabled={disabled}
      onSelectionChange={(key) => {
        const option = options.find(([id]) => id === key);
        if (option) onChange(option[0]);
      }}
    >
      {options.map(([id, title]) => <SelectItem key={id} id={id}>{title}</SelectItem>)}
    </Select>
  );
}

export function Lines({ label, value, onChange }: {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <Textarea
      label={label}
      hint="One per line"
      size="small"
      rows={2}
      value={value.join("\n")}
      onChange={(text) => onChange(text.split("\n"))}
      onBlur={() => {
        const lines = value.map((entry) => entry.trim()).filter(Boolean);
        if (lines.join("\n") !== value.join("\n")) onChange(lines);
      }}
    />
  );
}

export function Rows<T>({ label, items, create, onChange, children }: {
  label: string;
  items: T[];
  create: () => T;
  onChange: (items: T[]) => void;
  children: (item: T, update: (next: T) => void) => ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-body-medium">{label}</h4>
        <Button size="xs" variant="secondary" onClick={() => onChange([...items, create()])}>Add</Button>
      </div>
      {items.map((item, index) => (
        <div key={index} className="flex flex-col gap-2 rounded-xl border border-separator-border p-3">
          {children(item, (next) => onChange(items.map((old, i) => i === index ? next : old)))}
          <Button size="xs" variant="ghost" className="self-end" aria-label={`Remove ${label} entry ${index + 1}`}
            onClick={() => onChange(items.filter((_, i) => i !== index))}>Remove</Button>
        </div>
      ))}
    </div>
  );
}

export function readable(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
}

export function ErrorNotice({ message }: { message: string }) {
  return <p role="alert" className="rounded-xl bg-notification-error-background p-3 text-body-2-regular text-notification-error-foreground">{message}</p>;
}
