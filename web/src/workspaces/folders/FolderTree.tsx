import { useState } from "react";
import { RiArrowRightSLine, RiBookmarkFill, RiBookmarkLine, RiFileTextLine, RiFolder3Line, RiGitRepositoryLine } from "@remixicon/react";
import { Button, Collection, Tree, TreeItem, TreeItemContent } from "react-aria-components";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { StatusMark } from "@/ds/Status";
import { focusRing } from "@/ds/styles";
import { Tag } from "@/ds/Tag";
import type { ResourceEntry } from "../../types";
import type { FolderPath } from "../api";
import { STATUS } from "../context/resourceText";
import type { TreeNode } from "./useFolders";

const INDENT_REM = 1;

interface FolderTreeProps {
  workspace: string;
  tree: TreeNode[];
  /** The context resource of a file, if it is one. */
  resourceOf: (file: FolderPath) => ResourceEntry | undefined;
  /** False while nobody knows which files are in the context. */
  canLink?: boolean;
  expanded: ReadonlySet<string>;
  onExpand: (keys: Iterable<string>) => void;
  /** The key of the open file. */
  current: string | null;
  onOpen: (file: FolderPath) => void;
  /** Includes a file in the context resources, or unlinks it. */
  onToggleContext: (file: FolderPath) => void;
}

interface NodeProps extends Pick<FolderTreeProps, "resourceOf" | "canLink" | "current" | "onOpen" | "onToggleContext"> {
  node: TreeNode;
  onToggle: (key: string) => void;
}

function Node({ node, ...shared }: NodeProps) {
  const { resourceOf, canLink, current, onOpen, onToggle, onToggleContext } = shared;
  const { key, name, isFolder, isMissing, children } = node;
  const resource = isFolder ? undefined : resourceOf(node);
  const FolderGlyph = node.path ? RiFolder3Line : RiGitRepositoryLine;
  const Glyph = isFolder ? FolderGlyph : RiFileTextLine;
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
            {resource && (
              <>
                <StatusMark state={STATUS[resource.status].state} />
                <span className="sr-only">{STATUS[resource.status].label}</span>
              </>
            )}
            {!isFolder && (
              <IconButton
                size="small"
                className="ms-auto size-7"
                icon={resource ? RiBookmarkFill : RiBookmarkLine}
                label={resource ? `Unlink ${name} from Context Resources` : `Include ${name} in Context Resources`}
                isDisabled={!canLink}
                onPress={() => onToggleContext(node)}
              />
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

/** The project folders of a workspace and their files. The arrow keys move through it. */
export function FolderTree({ workspace, tree, resourceOf, canLink = true, expanded, onExpand, current, onOpen, onToggleContext }: FolderTreeProps) {
  const [isOpen, setOpen] = useState(true);
  const toggle = (key: string) =>
    onExpand(expanded.has(key) ? [...expanded].filter((other) => other !== key) : [...expanded, key]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
      <Button
        aria-expanded={isOpen}
        onPress={() => setOpen(!isOpen)}
        className={cx("flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-1 text-start text-caption tracking-wide text-ink-soft uppercase data-hovered:bg-ink/5", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
      >
        <RiArrowRightSLine aria-hidden className={cx("size-4 shrink-0 transition-transform rtl:rotate-180", isOpen && "rotate-90 rtl:rotate-90")} />
        <span className="truncate">{workspace} (Workspace)</span>
      </Button>
      {isOpen && tree.length === 0 && (
        <p className="px-3 py-2 text-caption font-normal text-ink-soft">No target repositories configured for this workspace.</p>
      )}
      {isOpen && tree.length > 0 && (
        <Tree
          aria-label="Project folders"
          items={tree}
          dependencies={[current, expanded, resourceOf, canLink, onToggleContext]}
          expandedKeys={expanded}
          onExpandedChange={(keys) => onExpand([...keys].map(String))}
          className="outline-none"
        >
          {(node) => (
            <Node key={node.key} node={node} resourceOf={resourceOf} canLink={canLink} current={current} onOpen={onOpen} onToggle={toggle} onToggleContext={onToggleContext} />
          )}
        </Tree>
      )}
    </div>
  );
}
