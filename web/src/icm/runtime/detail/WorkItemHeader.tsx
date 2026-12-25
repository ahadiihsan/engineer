import { RiArrowLeftSLine, RiArrowRightSLine, RiChat3Line, RiCloseLine } from "@remixicon/react";
import { TagInput } from "../../../components/TagInput";
import type { StateBadge } from "../board/model";
import { Button, IconButton } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { Status } from "@/ds/Status";

/** Moving to the work items before and after this one. */
export interface WorkItemNavigation {
  onPrev?: () => void;
  onNext?: () => void;
  prevLabel?: string;
  nextLabel?: string;
  positionLabel?: string;
}

export function WorkItemHeader({ itemId, title, badge, isStarted, tags, existingTags, onTagsChange, navigation, agent, onClose }: {
  itemId: string;
  title: string;
  badge: StateBadge | null;
  isStarted: boolean;
  tags: string[];
  existingTags: string[];
  onTagsChange: (tags: string[]) => void;
  navigation: WorkItemNavigation;
  /** The button that opens the session pane, when there is a session to show. */
  agent: { isOpen: boolean; onPress: () => void } | null;
  onClose: () => void;
}) {
  const { onPrev, onNext, prevLabel, nextLabel, positionLabel } = navigation;
  return (
    <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line bg-surface px-3 py-2.5 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {(onPrev || onNext) && (
          <div className="flex shrink-0 items-center gap-1.5" aria-label={positionLabel ? `Work item ${positionLabel}` : "Navigate work items"}>
            <ButtonGroup>
              <GroupButton
                icon={RiArrowLeftSLine}
                isDisabled={!onPrev}
                label={prevLabel ? `Previous work item: ${prevLabel}` : "Previous work item"}
                onPress={() => onPrev?.()}
              />
              <GroupButton
                icon={RiArrowRightSLine}
                isDisabled={!onNext}
                label={nextLabel ? `Next work item: ${nextLabel}` : "Next work item"}
                onPress={() => onNext?.()}
              />
            </ButtonGroup>
          </div>
        )}
        <span className="shrink-0 font-mono text-label text-ink-soft">
          {itemId}
        </span>
        <span aria-hidden className="text-ink-soft">/</span>
        <h2 className="truncate text-title text-ink">
          {title}
        </h2>
        {badge ? (
          <Status state={badge.state}>{badge.label}</Status>
        ) : !isStarted ? (
          <Status state="idle">Not started</Status>
        ) : null}
        <div className="basis-full pt-1">
          <TagInput
            tags={tags}
            onChange={onTagsChange}
            suggestions={existingTags}
            placeholder="Add tag…"
            compact
            className="max-w-md"
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {agent && (
          <Button
            variant={agent.isOpen ? "primary" : "secondary"}
            size="small"
            icon={RiChat3Line}
            aria-pressed={agent.isOpen}
            tip={agent.isOpen ? "Hide the agent session" : "Show the agent session beside the work"}
            onPress={agent.onPress}
          >
            Agent
          </Button>
        )}
        <IconButton icon={RiCloseLine} size="small" label="Close work item" onPress={onClose} />
      </div>
    </header>
  );
}
