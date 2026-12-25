import { Skeleton } from "@/ds/Skeleton";
import { useCallback, useState } from "react";
import { cx } from "@/ds/cx";
import { EmptyState } from "@/ds/EmptyState";
import { Notice } from "@/ds/Notice";
import { SearchField } from "@/ds/TextField";
import type { LocalFileCitation } from "../../components/RichMarkdown";
import type { ResourceEntry } from "../../types";
import { useAction } from "../../utils/useAction";
import type { FolderPath } from "../api";
import { resourceOf, toggleLink } from "./contextLinks";
import { FilePane, type OpenFile } from "./FilePane";
import { FolderTree } from "./FolderTree";
import { keyOf, useFolders } from "./useFolders";

interface DirectoryPaneProps {
  workspace: string;
  /** A file to open right away. */
  file?: LocalFileCitation | null;
  /** The context resources. Undefined until they were loaded. */
  context?: ResourceEntry[];
  onContextChanged: () => Promise<void>;
  theme: "light" | "dark";
}

const CARD = "min-h-0 min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest @min-[42rem]/shell:flex";

/** Look through the project folders and read a file, without changing anything. */
export function DirectoryPane({ workspace, file, context, onContextChanged, theme }: DirectoryPaneProps) {
  const [filter, setFilter] = useState("");
  const folders = useFolders(workspace, filter);
  const linking = useAction();
  const [open, setOpen] = useState<OpenFile | null>(file ? { reference: file.ref, line: file.line } : null);
  const [current, setCurrent] = useState<string | null>(null);
  const { reveal } = folders;
  const error = folders.error || linking.error;

  const showInTree = useCallback((place: FolderPath | null) => {
    setCurrent(place && keyOf(place));
    if (place) reveal(place);
  }, [reveal]);

  const find = useCallback((place: FolderPath) => resourceOf(context, place), [context]);
  const { run } = linking;
  const toggle = useCallback((place: FolderPath) => void run(async () => {
    await toggleLink(workspace, place, find(place));
    await onContextChanged();
  }), [run, workspace, find, onContextChanged]);

  return (
    <div className="grid min-h-0 flex-1 gap-4 p-4 @min-[42rem]/shell:grid-cols-[minmax(15rem,21rem)_minmax(0,1fr)]">
      <div className={cx(CARD, open ? "hidden" : "flex")}>
        <div className="shrink-0 border-b border-line p-3">
          <SearchField label="Filter directory files" placeholder="Filter loaded paths…" value={filter} onChange={setFilter} />
        </div>
        {error && <Notice tone="error" className="m-2">{error}</Notice>}
        {folders.isLoading ? (
          <Skeleton label="Loading folders" rows={5} className="p-4" />
        ) : (
          <FolderTree
            workspace={workspace}
            tree={folders.tree}
            resourceOf={find}
            canLink={context !== undefined}
            expanded={folders.expanded}
            onExpand={folders.expand}
            current={current}
            onOpen={(place) => setOpen({ target: place.target, path: place.path })}
            onToggleContext={toggle}
          />
        )}
      </div>
      <section aria-label="Open file" className={cx(CARD, open ? "flex" : "hidden")}>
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
          <EmptyState title="Select a file to preview">Click the bookmark icon on any file to link it into Context Resources without copying.</EmptyState>
        )}
      </section>
    </div>
  );
}
