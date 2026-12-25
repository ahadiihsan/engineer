import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { FileRow } from "../files/FileRow";
import { FolderTree } from "../folders/FolderTree";
import { keyOf, type TreeNode } from "../folders/useFolders";
import { FILES, RESOURCES } from "./sampleWorkspace";

const meta: Meta = { title: "Workspaces/Files" };
export default meta;
type Story = StoryObj;

const nothing = () => {};
const done = async () => {};

/** Deleting asks right in the row. The filled bookmark marks a context resource. */
export const Rows: Story = {
  render: () => (
    <ul className="max-w-4xl divide-y divide-line rounded-panel border border-line bg-surface shadow-rest">
      {FILES.map((file) => (
        <FileRow
          key={file.id}
          file={file}
          resource={RESOURCES.find(({ path }) => path === file.relative_path)}
          onPreview={nothing}
          onToggleContext={done}
          onDelete={done}
          onOpenWorkItem={nothing}
        />
      ))}
    </ul>
  ),
};

const node = (path: string, children?: TreeNode[], isMissing = false): TreeNode => {
  const place = { target: "shop", path };
  return { ...place, key: keyOf(place), name: path.split("/").at(-1) || "shop", isFolder: Boolean(children), isMissing, children };
};
const TREE = [
  node("", [node("src", [node("src/cart.ts"), node("src/checkout.ts")]), node("README.md")]),
  { ...node("", [], true), target: "legacy", key: keyOf({ target: "legacy", path: "" }), name: "legacy" },
];

function TreeDemo({ tree }: { tree: TreeNode[] }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set([TREE[0].key, TREE[0].children![0].key]));
  const [current, setCurrent] = useState<string | null>(null);
  return (
    <div className="flex h-80 w-80 flex-col rounded-panel border border-line bg-surface shadow-rest">
      <FolderTree
        workspace="shop"
        tree={tree}
        resourceOf={({ path }) => RESOURCES.find((resource) => resource.path === path)}
        expanded={expanded}
        onExpand={(keys) => setExpanded(new Set(keys))}
        current={current}
        onOpen={(place) => setCurrent(keyOf(place))}
        onToggleContext={nothing}
      />
    </div>
  );
}
export const Directory: Story = { render: () => <TreeDemo tree={TREE} /> };
export const EmptyDirectory: Story = { render: () => <TreeDemo tree={[]} /> };
