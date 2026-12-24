import { RiArrowRightSLine, RiBookmarkFill, RiFileTextLine, RiFolder3Line } from "@remixicon/react";
import { Button, Collection, Tree, TreeItem, TreeItemContent } from "react-aria-components";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import { Tag } from "@/ds/Tag";
import type { FolderPath } from "../api";
import type { TreeNode } from "./useFolders";

const INDENT_REM = 1;

interface FolderTreeProps {
  tree: TreeNode[];
  isInContext: (file: FolderPath) => boolean;
  expanded: ReadonlySet<string>;
  onExpand: (keys: Iterable<string>) => void;
  /** The key of the open file. */
  current: string | null;
  onOpen: (file: FolderPath) => void;
}

interface NodeProps extends Pick<FolderTreeProps, "isInContext" | "current" | "onOpen"> {
  node: TreeNode;
  onToggle: (key: string) => void;
}

function Node({ node, ...shared }: NodeProps) {
  const { isInContext, current, onOpen, onToggle } = shared;
  const { key, name, isFolder, isMissing, children } = node;
  const Glyph = isFolder ? RiFolder3Line : RiFileTextLine;
  return (
    <TreeItem
      id={key}
      textValue={name}
      hasChildItems={isFolder}
      onAction={() => (isFolder ? onToggle(key) : onOpen(node))}
      className={cx("cursor-pointer rounded-control data-hovered:bg-ink/5", key === current && "bg-ink/8", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
    >
      <TreeItemContent>
        {({ level, isExpanded }) => (
          <div className="flex h-8 items-center gap-1.5 pe-2" style={{ paddingInlineStart: `${(level - 1) * INDENT_REM + 0.25}rem` }}>
            {isFolder ? (
              <Button slot="chevron" className="flex size-5 shrink-0 cursor-pointer items-center justify-center text-ink-soft outline-none">
                <RiArrowRightSLine aria-hidden className={cx("size-4 transition-transform rtl:rotate-180", isExpanded && "rotate-90 rtl:rotate-90")} />
              </Button>
            ) : (
              <span className="w-5 shrink-0" />
            )}
            <Glyph aria-hidden className="size-4 shrink-0 text-ink-soft" />
            <span className="truncate text-compact text-ink">{name}</span>
            {isExpanded && !children && !isMissing && <span className="text-caption font-normal text-ink-soft">Loading…</span>}
            {isMissing && <Tag>Missing</Tag>}
            {!isFolder && isInContext(node) && (
              <>
                <RiBookmarkFill aria-hidden className="ms-auto size-3.5 shrink-0 text-ink-soft" />
                <span className="sr-only">in the context</span>
              </>
            )}
          </div>
        )}
      </TreeItemContent>
      <Collection items={children ?? []}>
        {(child) => <Node key={child.key} node={child} {...shared} />}
      </Collection>
    </TreeItem>
  );
}

/** Project folders and their files. The arrow keys move through it. */
export function FolderTree({ tree, isInContext, expanded, onExpand, current, onOpen }: FolderTreeProps) {
  const toggle = (key: string) =>
    onExpand(expanded.has(key) ? [...expanded].filter((other) => other !== key) : [...expanded, key]);
  return (
    <Tree
      aria-label="Project folders"
      items={tree}
      dependencies={[current, expanded, isInContext]}
      expandedKeys={expanded}
      onExpandedChange={(keys) => onExpand([...keys].map(String))}
      className="min-h-0 flex-1 overflow-y-auto p-2 outline-none"
    >
      {(node) => <Node key={node.key} node={node} isInContext={isInContext} current={current} onOpen={onOpen} onToggle={toggle} />}
    </Tree>
  );
}
