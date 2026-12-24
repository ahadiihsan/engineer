import { RiChat3Line, RiSparklingLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import type { ChatPurpose } from "./chatRequest";

const CHOICES = [
  {
    purpose: "intake", icon: RiSparklingLine, title: "Break down a PRD",
    text: "Split a large request into atomic work items with tags and confirmation.",
  },
  { purpose: "general", icon: RiChat3Line, title: "General chat", text: "Ask questions, inspect repos, or explore the workspace." },
] as const;

/** Shown while no chat is open. */
export function StartScreen({ workspace, onStart }: { workspace: string; onStart: (purpose: ChatPurpose) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto px-6 py-10">
      <div className="flex flex-col gap-1 text-center">
        <h2 className="text-heading text-ink">Workspace chat · {workspace}</h2>
        <p className="text-body text-ink-soft">Choose how you want to start.</p>
      </div>
      <div className="grid w-full max-w-lg gap-3 sm:grid-cols-2">
        {CHOICES.map(({ purpose, icon: Glyph, title, text }) => (
          <AriaButton
            key={purpose}
            onPress={() => onStart(purpose)}
            className={cx("flex cursor-pointer flex-col items-start gap-1 rounded-panel border border-line-strong bg-ground p-4 text-start transition-colors data-hovered:border-ink-soft", focusRing)}
          >
            <span className="mb-1 inline-flex size-8 items-center justify-center rounded-control bg-surface text-ink-soft">
              <Glyph aria-hidden className="size-4" />
            </span>
            <span className="text-label text-ink">{title}</span>
            <span className="text-caption font-normal text-ink-soft">{text}</span>
          </AriaButton>
        ))}
      </div>
    </div>
  );
}
