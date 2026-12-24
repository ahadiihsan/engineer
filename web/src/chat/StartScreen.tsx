import { RiChat3Line, RiFileList3Line } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import type { ChatPurpose } from "./chatRequest";

const CHOICES = [
  { purpose: "general", icon: RiChat3Line, title: "General chat", text: "Ask questions or let an agent look around in the project." },
  { purpose: "intake", icon: RiFileList3Line, title: "Break down a PRD", text: "Turn a large request into work items. You confirm each one." },
] as const;

/** Shown while no chat is open. */
export function StartScreen({ workspace, onStart }: { workspace: string; onStart: (purpose: ChatPurpose) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto px-6 py-10">
      <div className="flex flex-col gap-1 text-center">
        <h2 className="text-heading text-ink">Chat in {workspace}</h2>
        <p className="text-body text-ink-soft">Choose how you want to start.</p>
      </div>
      <div className="grid w-full max-w-lg gap-3 sm:grid-cols-2">
        {CHOICES.map(({ purpose, icon: Glyph, title, text }) => (
          <AriaButton
            key={purpose}
            onPress={() => onStart(purpose)}
            className={cx("flex cursor-pointer flex-col items-start gap-1 rounded-card border border-line p-4 text-start transition-colors data-hovered:border-ink-soft", focusRing)}
          >
            <Glyph aria-hidden className="mb-1 size-5 text-ink-soft" />
            <span className="text-label text-ink">{title}</span>
            <span className="text-body text-ink-soft">{text}</span>
          </AriaButton>
        ))}
      </div>
    </div>
  );
}
