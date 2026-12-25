import { RiFileList3Line, RiFolderOpenLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { SettingsCard, SettingsSection } from "./SettingsSection";

interface StorageSectionProps {
  /** Where ecplane keeps the files of the workspace. */
  path: string;
  error?: string;
  isOpening?: boolean;
  onOpenFolder: () => void;
  onManageFiles: () => void;
}

export function StorageSection({ path, error, isOpening, onOpenFolder, onManageFiles }: StorageSectionProps) {
  return (
    <SettingsSection title="Internal storage">
      <SettingsCard title="Workspace folder" details={<span title={path} className="truncate font-mono text-caption font-normal text-ink-soft">{path}</span>}>
        <Button size="small" icon={RiFolderOpenLine} isPending={isOpening} onPress={onOpenFolder}>Open in Explorer</Button>
        <Button size="small" icon={RiFileList3Line} onPress={onManageFiles}>Manage files</Button>
      </SettingsCard>
      {error && <Notice tone="error">{error}</Notice>}
    </SettingsSection>
  );
}
