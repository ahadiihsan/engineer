import { useId, useState, type ReactNode } from "react";
import { RiArrowLeftLine, RiArrowRightLine, RiCheckboxCircleFill, RiCircleLine, RiNodeTree } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { directionalIconClass } from "@/utils/directional-icon";
import { cx } from "@/utils/cx";
import { RichMarkdown } from "./RichMarkdown";
import type { TicketCard } from "../types";

interface TaskListProps {
  tickets: TicketCard[];
  theme: "light" | "dark";
  renderState: (ticket: TicketCard) => ReactNode;
  onOpen: (ticket: TicketCard) => void;
}

const pillClass = "max-w-full gap-1.5 rounded-full border border-separator-border-strong px-2.5 py-0.5 whitespace-normal wrap-anywhere";
const nodeId = (id: string) => id.replace(/[^a-zA-Z0-9_]/g, "_");

function dependencyGraph(tickets: TicketCard[]) {
  const nodes = tickets.map((ticket) => {
    const title = ticket.title.replace(/"/g, "'").slice(0, 36);
    return `  ${nodeId(ticket.id)}["${ticket.id}: ${title}"]`;
  });
  const edges = tickets.flatMap((ticket) =>
    (ticket.depends_on ?? []).map((dependency) => `  ${nodeId(dependency)} --> ${nodeId(ticket.id)}`),
  );
  return ["```mermaid", "flowchart LR", ...nodes, ...edges, "```"].join("\n");
}

export function TaskList({ tickets, theme, renderState, onOpen }: TaskListProps) {
  const [mapOpen, setMapOpen] = useState(false);
  const mapId = useId();
  const fade = useScrollFade();
  const doneCount = tickets.filter((ticket) => ticket.status === "done").length;
  const allDone = doneCount === tickets.length;
  const hasDependencies = tickets.some((ticket) => ticket.depends_on?.length);

  return (
    <div className="stage-enter @container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6 sm:py-5">
        <Chip
          variant="caption"
          color="soft"
          className={cx(pillClass, "tabular-nums", allDone && "bg-notification-success-background text-notification-success-foreground")}
        >
          {allDone && <RiCheckboxCircleFill aria-hidden className="size-3.5 shrink-0" />}
          {doneCount}/{tickets.length} Done
        </Chip>
        {hasDependencies && (
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiNodeTree}
            aria-controls={mapId}
            aria-expanded={mapOpen}
            onClick={() => setMapOpen((open) => !open)}
          >
            Dependency map
          </Button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <section
          aria-label="Task content"
          tabIndex={0}
          onScroll={fade.onScroll}
          className="h-full overflow-y-auto px-4 pb-5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring sm:px-6"
        >
          {hasDependencies && (
            <div id={mapId} hidden={!mapOpen} className="mb-3 rounded-xl border border-separator-border-strong bg-background-secondary-default p-4">
              {mapOpen && <RichMarkdown content={dependencyGraph(tickets)} theme={theme} stripLeadingH1={false} />}
            </div>
          )}
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {tickets.map((ticket) => {
              const dependencies = ticket.depends_on ?? [];
              const dependencyLabel = dependencies.every((id) => /^TICKET-\d+$/.test(id))
                ? dependencies.map((id, index) => index === 0 ? id : id.slice("TICKET-".length)).join(", ")
                : dependencies.join(", ");
              const pathCount = ticket.target_paths.length;
              const titlePrefix = `${ticket.id}: `;
              const title = ticket.title.startsWith(titlePrefix) ? ticket.title.slice(titlePrefix.length) : ticket.title;
              return (
                <li key={ticket.file}>
                  <button
                    type="button"
                    onClick={() => onOpen(ticket)}
                    className="grid min-h-16 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-xl border border-separator-border-strong bg-background-secondary-default px-4 py-3 text-start transition-colors hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring @3xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,auto)_auto] @3xl:gap-x-4"
                  >
                    <span className="col-start-1 row-start-1 inline-flex min-w-0 items-center gap-2.5">
                      {ticket.status === "done" ? (
                        <>
                          <RiCheckboxCircleFill aria-hidden className="size-5 shrink-0 text-notification-success-foreground" />
                          <span className="sr-only">Done</span>
                        </>
                      ) : (
                        <RiCircleLine aria-hidden className="size-5 shrink-0 text-foreground-icon-tertiary" />
                      )}
                      <span className="wrap-anywhere font-mono text-caption-1-medium text-text-tertiary">{ticket.id}</span>
                    </span>
                    <span className="col-start-1 row-start-2 min-w-0 wrap-anywhere text-body-medium text-text-primary @3xl:col-start-2 @3xl:row-start-1">
                      {title}
                    </span>
                    <span className="col-start-1 row-start-3 flex min-w-0 flex-wrap items-center gap-1.5 @3xl:col-start-3 @3xl:row-start-1 @3xl:max-w-72 @3xl:justify-end @5xl:max-w-96">
                      {ticket.status !== "done" && renderState(ticket)}
                      {ticket.target_repo && <Chip variant="caption" color="soft" className={pillClass}>{ticket.target_repo}</Chip>}
                      <Chip variant="caption" color="soft" className={pillClass} title={ticket.target_paths.join(", ") || undefined}>
                        {pathCount ? `${pathCount} ${pathCount === 1 ? "path" : "paths"}` : "All paths"}
                      </Chip>
                      {dependencies.length > 0 && (
                        <Chip variant="caption" color="purple" className={cx(pillClass, "bg-status-purple-background/40")} title={dependencies.join(", ")}>
                          <RiArrowLeftLine aria-hidden className={cx("size-3.5 shrink-0", directionalIconClass(RiArrowLeftLine))} />
                          <span className="sr-only">Depends on {dependencies.join(", ")}</span>
                          <span aria-hidden>{dependencyLabel}</span>
                        </Chip>
                      )}
                    </span>
                    <RiArrowRightLine
                      aria-hidden
                      className={cx("col-start-2 row-span-3 row-start-1 size-4 text-foreground-icon-tertiary @3xl:col-start-4 @3xl:row-span-1", directionalIconClass(RiArrowRightLine))}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        <ScrollFade progress={fade.progress} />
      </div>
    </div>
  );
}
