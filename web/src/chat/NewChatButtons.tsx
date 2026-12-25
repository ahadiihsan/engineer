import { RiAddLine, RiSparklingLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { WorkspacePicker } from "../workspaces/WorkspacePicker";
import type { ChatPurpose } from "./chatRequest";

const CHOICES = [
  { purpose: "general", label: "New chat", title: "New chat workspace", icon: RiAddLine, variant: "secondary" },
  { purpose: "intake", label: "New PRD intake", title: "PRD intake workspace", icon: RiSparklingLine, variant: "quiet" },
] as const;

interface NewChatButtonsProps {
  workspaces: readonly string[];
  onPick: (purpose: ChatPurpose, workspace: string) => void;
}

/** The two ways to start a chat. With several workspaces, they ask which one first. */
export function NewChatButtons({ workspaces, onPick }: NewChatButtonsProps) {
  return CHOICES.map(({ purpose, label, title, icon, variant }) => {
    const shared = { variant, icon, size: "small", className: "w-full justify-start" } as const;
    return workspaces.length > 1 ? (
      <WorkspacePicker
        key={purpose}
        title={title}
        workspaces={workspaces}
        onPick={(workspace) => onPick(purpose, workspace)}
        trigger={<Button {...shared}>{label}</Button>}
      />
    ) : (
      <Button key={purpose} {...shared} isDisabled={workspaces.length === 0} onPress={() => onPick(purpose, workspaces[0])}>{label}</Button>
    );
  });
}
