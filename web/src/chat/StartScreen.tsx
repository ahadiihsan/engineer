import { RiArrowRightLine, RiChat3Line, RiSparklingLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { focusRing, liftCard } from "@/ds/styles";
import type { ChatPurpose } from "./chatRequest";

const CHOICES = [
  {
    purpose: "intake", icon: RiSparklingLine, title: "Break down a PRD",
    text: "Split a large request into atomic work items with tags and confirmation.",
  },
  { purpose: "general", icon: RiChat3Line, title: "General chat", text: "Ask questions, inspect repos, or explore the workspace." },
] as const;

/** Each card arrives a moment after the one before it. */
const STAGGER_MS = 70;

/** Shown while no chat is open. */
export function StartScreen({ workspace, onStart }: { workspace: string; onStart: (purpose: ChatPurpose) => void }) {
  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col items-center justify-center gap-7 overflow-y-auto px-6 py-10">
      <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
      <div className="flex flex-col items-center gap-2 text-center motion-safe:animate-rise-in">
        <h2 className="text-display text-balance text-ink">Workspace chat · {workspace}</h2>
        <p className="text-body text-ink-soft">Choose how you want to start.</p>
      </div>
      <div className="grid w-full max-w-xl gap-3 sm:grid-cols-2">
        {CHOICES.map(({ purpose, icon: Glyph, title, text }, index) => (
          <AriaButton
            key={purpose}
            onPress={() => onStart(purpose)}
            style={{ animationDelay: `${(index + 1) * STAGGER_MS}ms` }}
            className={cx("group flex cursor-pointer flex-col items-start gap-1 rounded-panel p-4 text-start motion-safe:animate-rise-in", liftCard, focusRing)}
          >
            <span className="mb-2 flex w-full items-center justify-between">
              <span className="inline-flex size-9 items-center justify-center rounded-control border border-line bg-ground text-ink transition-[background-color,color,border-color] duration-200 group-data-hovered:border-ink group-data-hovered:bg-ink group-data-hovered:text-surface">
                <Glyph aria-hidden className="size-4.5" />
              </span>
              <RiArrowRightLine
                aria-hidden
                className="size-4 -translate-x-1 text-ink-soft opacity-0 transition-[opacity,translate] duration-200 ease-swift group-data-hovered:translate-x-0 group-data-hovered:opacity-100 rtl:rotate-180"
              />
            </span>
            <span className="text-label text-ink">{title}</span>
            <span className="text-caption font-normal text-pretty text-ink-soft">{text}</span>
          </AriaButton>
        ))}
      </div>
    </div>
  );
}
