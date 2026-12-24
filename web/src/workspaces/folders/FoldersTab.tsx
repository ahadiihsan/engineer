import { useCallback, useState } from "react";
import { cx } from "@/ds/cx";
import { EmptyState } from "@/ds/EmptyState";
import { Notice } from "@/ds/Notice";
import { SearchField } from "@/ds/TextField";
import type { LocalFileCitation } from "../../components/RichMarkdown";
import type { FolderPath } from "../api";
import type { ResourceEntry } from "../../types";
import { resourceOf } from "./contextLinks";
import { FilePane, type OpenFile } from "./FilePane";
import { FolderTree } from "./FolderTree";
import { keyOf, useFolders } from "./useFolders";

interface FoldersTabProps {
  workspace: string;
  /** A file to open right away. */
  file?: LocalFileCitation | null;
  /** What agents can search. Undefined until it was loaded. */
  context?: ResourceEntry[];
  onContextChanged: () => Promise<void>;
  theme: "light" | "dark";
}

/** Look through the project folders and read a file, without changing anything. */
export function FoldersTab({ workspace, file, context, onContextChanged, theme }: FoldersTabProps) {
  const [filter, setFilter] = useState("");
  const folders = useFolders(workspace, filter);
  const [open, setOpen] = useState<OpenFile | null>(file ? { reference: file.ref, line: file.line } : null);
  const [current, setCurrent] = useState<string | null>(null);
  const { reveal } = folders;

  const showInTree = useCallback((place: FolderPath | null) => {
    setCurrent(place && keyOf(place));
    if (place) reveal(place);
  }, [reveal]);

  const isInContext = useCallback((place: FolderPath) => Boolean(resourceOf(context, place)), [context]);

  if (!folders.isLoading && !folders.error && folders.tree.length === 0) {
    return <EmptyState title="No project folders yet">Add a folder in the settings of this workspace to look through its files.</EmptyState>;
  }
  return (
    <div className="flex min-h-0 flex-1">
      <div className={cx("min-h-0 w-full shrink-0 flex-col border-line @min-[42rem]/shell:flex @min-[42rem]/shell:w-72 @min-[42rem]/shell:border-e", open ? "hidden" : "flex")}>
        <div className="shrink-0 border-b border-line p-2">
          <SearchField label="Filter the open folders" placeholder="Filter open folders…" value={filter} onChange={setFilter} />
        </div>
        {folders.error && <Notice tone="error" className="m-2">{folders.error}</Notice>}
        {folders.isLoading ? (
          <p role="status" className="p-4 text-body text-ink-soft">Loading folders…</p>
        ) : (
          <FolderTree
            tree={folders.tree}
            isInContext={isInContext}
            expanded={folders.expanded}
            onExpand={folders.expand}
            current={current}
            onOpen={(place) => setOpen({ target: place.target, path: place.path })}
          />
        )}
      </div>
      <section aria-label="Open file" className={cx("min-h-0 min-w-0 flex-1 flex-col @min-[42rem]/shell:flex", open ? "flex" : "hidden")}>
        {open ? (
          <FilePane
            key={JSON.stringify(open)}
            workspace={workspace}
            file={open}
            onLoaded={showInTree}
            context={context}
            onContextChanged={onContextChanged}
            onBack={() => setOpen(null)}
            theme={theme}
          />
        ) : (
          <EmptyState title="Pick a file to read it">Add a file to the context and agents can find what is in it.</EmptyState>
        )}
      </section>
    </div>
  );
}
