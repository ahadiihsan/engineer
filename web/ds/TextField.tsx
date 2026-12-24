import { RiCloseLine, RiSearchLine } from "@remixicon/react";
import type { ReactNode } from "react";
import {
  Button as AriaButton,
  FieldError,
  Group,
  Input,
  Label,
  SearchField as AriaSearchField,
  Text,
  TextArea,
  TextField as AriaTextField,
  type SearchFieldProps as AriaSearchFieldProps,
  type TextFieldProps as AriaTextFieldProps,
} from "react-aria-components";
import { cx } from "./cx";
import { focusRing } from "./styles";
import { Kbd } from "./Kbd";

/** A field sits a hair below the surface; with the caret inside it gets a halo. */
const BOX =
  "rounded-control border border-line-strong bg-surface text-body text-ink shadow-rest transition-[border-color,box-shadow,background-color] duration-150 ease-out";
const INPUT = "w-full outline-none placeholder:text-ink-soft";

interface TextFieldProps extends Omit<AriaTextFieldProps, "children" | "className" | "style" | "isInvalid"> {
  label: string;
  hint?: ReactNode;
  /** What is wrong and how to fix it. Takes the place of the hint. */
  error?: string;
  placeholder?: string;
  /** More than one makes it a multi-line field. */
  rows?: number;
}

export function TextField({ label, hint, error, placeholder, rows = 1, ...props }: TextFieldProps) {
  const inputClass = cx(
    BOX,
    INPUT,
    "px-3 data-hovered:border-ink/35 data-focused:border-ink data-focused:shadow-halo data-focused:outline-hidden data-invalid:border-fail data-disabled:bg-ground data-disabled:text-ink-soft data-disabled:shadow-none",
  );
  return (
    // Without an `error`, the field's own checks (required, validate) decide. With one, it is only shown:
    // the browser must not block sending the form again.
    <AriaTextField
      {...props}
      isInvalid={error ? true : undefined}
      validationBehavior={error ? "aria" : props.validationBehavior}
      className="flex flex-col gap-1.5"
    >
      <Label className="text-label text-ink">{label}</Label>
      {rows > 1 ? (
        <TextArea rows={rows} placeholder={placeholder} className={cx(inputClass, "resize-y py-2")} />
      ) : (
        <Input placeholder={placeholder} className={cx(inputClass, "h-10")} />
      )}
      {hint && !error && (
        <Text slot="description" className="text-caption text-ink-soft">
          {hint}
        </Text>
      )}
      <FieldError className="text-caption text-fail motion-safe:animate-rise-in">{error}</FieldError>
    </AriaTextField>
  );
}

interface SearchFieldProps extends Omit<AriaSearchFieldProps, "children" | "className" | "style"> {
  /** Read aloud; not shown. */
  label: string;
  placeholder?: string;
  shortcut?: string;
}

export function SearchField({ label, placeholder, shortcut, ...props }: SearchFieldProps) {
  return (
    <AriaSearchField {...props} aria-label={label} className="group min-w-0">
      <Group className={cx(BOX, "flex h-10 items-center gap-2 bg-ground px-3 shadow-none data-hovered:border-ink/35 data-focus-within:border-ink data-focus-within:bg-surface data-focus-within:shadow-halo data-focus-within:outline-hidden group-data-disabled:opacity-50")}>
        <RiSearchLine aria-hidden className="size-4 shrink-0 text-ink-soft transition-colors duration-150 group-focus-within:text-ink" />
        <Input
          placeholder={placeholder}
          className={cx(INPUT, "min-w-0 flex-1 bg-transparent [&::-webkit-search-cancel-button]:hidden")}
        />
        {shortcut && (
          <span aria-hidden className="hidden group-data-empty:inline-flex">
            <Kbd>{shortcut}</Kbd>
          </span>
        )}
        <AriaButton
          className={cx("-me-1 cursor-pointer rounded-md p-1 text-ink-soft transition-colors duration-150 data-hovered:bg-ink/6 data-hovered:text-ink group-data-empty:hidden", focusRing)}
        >
          <RiCloseLine aria-hidden className="size-4" />
        </AriaButton>
      </Group>
    </AriaSearchField>
  );
}
