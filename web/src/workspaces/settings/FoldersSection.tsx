import type { ReactNode } from "react";
import { RiFolder3Line, RiFolderAddLine, RiGithubLine } from "@remixicon/react";
import { Link } from "react-aria-components";
import { Button } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Notice } from "@/ds/Notice";
import { focusRing } from "@/ds/styles";
import { Tag } from "@/ds/Tag";
import { folderName } from "../folderName";
import { ADD_LINE, SettingsCard, SettingsList, SettingsRow, SettingsSection } from "./SettingsSection";

interface FoldersSectionProps {
  folders: string[];
  /** The GitHub repository of each folder, as `owner/name`. */
  repositories: Record<string, string | null>;
  /** Shows and switches the branch of the first folder. Left out while there is none. */
  branchControl?: ReactNode;
  error?: string;
  isPicking?: boolean;
  isDisabled?: boolean;
  onAdd: () => void;
  onRemove: (path: string) => void;
}

function RepositoryLink({ repository }: { repository: string }) {
  return (
    <Link
      href={`https://github.com/${repository}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${repository} on GitHub`}
      className={cx("inline-flex shrink-0 items-center gap-1 rounded-md text-caption text-ink-soft data-hovered:text-ink", focusRing)}
    >
      <RiGithubLine aria-hidden className="size-4" />
      <span className="hidden sm:inline">{repository}</span>
    </Link>
  );
}

export function FoldersSection({ folders, repositories, branchControl, error, isPicking, isDisabled = false, onAdd, onRemove }: FoldersSectionProps) {
  return (
    <SettingsSection title="Source folders">
      <SettingsList
        add={<Button variant="quiet" icon={RiFolderAddLine} className={ADD_LINE} isDisabled={isDisabled} isPending={isPicking} onPress={onAdd}>Add folder</Button>}
      >
        {folders.map((path, index) => {
          const repository = repositories[path];
          return (
            <SettingsRow key={path} icon={RiFolder3Line} title={folderName(path)} details={path} isDisabled={isDisabled} onRemove={() => onRemove(path)}>
              {repository && <RepositoryLink repository={repository} />}
              {index === 0 && <Tag>Primary</Tag>}
            </SettingsRow>
          );
        })}
      </SettingsList>
      {error && <Notice tone="error">{error}</Notice>}
      {branchControl && (
        <SettingsCard
          title="Branch & worktree"
          details={<span className="text-caption font-normal text-ink-soft">New work-item branches are created from the workspace's active branch.</span>}
        >
          {branchControl}
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
