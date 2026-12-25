import { useState, type ReactElement } from "react";
import { RiFolder3Line } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { Popover } from "@/ds/Popover";
import { focusRing } from "@/ds/styles";
import { SearchField } from "@/ds/TextField";

interface WorkspacePickerProps {
  title: string;
  workspaces: readonly string[];
  onPick: (workspace: string) => void;
  /** The design system button that opens it. */
  trigger: ReactElement;
}

/** Asks which workspace, right where the button is. */
export function WorkspacePicker({ title, workspaces, onPick, trigger }: WorkspacePickerProps) {
  const [isOpen, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const change = (open: boolean) => {
    setOpen(open);
    setQuery("");
  };
  const found = workspaces.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Popover title={title} placement="bottom start" isOpen={isOpen} onOpenChange={change} trigger={trigger}>
      <div className="flex flex-col gap-2">
        <SearchField autoFocus label="Filter workspaces" placeholder="Filter workspaces…" value={query} onChange={setQuery} />
        <ul className="-mx-2 flex flex-col gap-0.5">
          {found.map((id) => (
            <li key={id}>
              <AriaButton
                onPress={() => {
                  change(false);
                  onPick(id);
                }}
                className={cx("flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start text-label data-hovered:bg-ink/5", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
              >
                <RiFolder3Line aria-hidden className="size-4 shrink-0 text-ink-soft" />
                <span className="truncate">{id}</span>
              </AriaButton>
            </li>
          ))}
          {found.length === 0 && <li className="px-2 py-2 text-caption font-normal text-ink-soft">No matching workspaces</li>}
        </ul>
      </div>
    </Popover>
  );
}
