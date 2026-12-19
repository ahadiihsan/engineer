"use client";

import { RiArrowRightSLine, RiDashboard3Line, RiRefreshLine } from "@remixicon/react";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { Meter, type MeterTone } from "@/components/base/meter/meter";
import { Popover, PopoverHeader, PopoverTrigger } from "@/components/base/popover/popover";
import { cx } from "@/utils/cx";
import type { AgentLimit, NavigationLayout } from "../types";
import { AgentIcon } from "./AgentIcon";

function remainingTone(remaining: number): MeterTone {
  if (remaining <= 20) return "error";
  if (remaining <= 45) return "warning";
  return "accent";
}

function AgentLimitsList({ limits, compact }: { limits: AgentLimit[]; compact: boolean }) {
  const fade = useScrollFade();

  return (
    <div className="relative flex min-h-0 flex-col">
      <ul
        aria-label="Agent quota windows"
        tabIndex={0}
        onScroll={fade.onScroll}
        className="min-h-0 max-h-104 divide-y divide-separator-border overflow-y-auto overscroll-contain px-5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
      >
        {limits.map((agent) => {
          const showAllWindows = agent.id === "codex" || agent.id === "agy";
          const summarize = compact && !showAllWindows;
          const windows = agent.status === "ok"
            ? (showAllWindows ? agent.windows : agent.windows.slice(0, 4))
            : [];
          return (
            <li key={agent.id} className={cx("flex flex-col", compact ? "gap-2 py-3" : "gap-3 py-4")}>
              <div className={cx("flex items-center gap-x-3 gap-y-1", compact ? "flex-wrap" : "justify-between")}>
                <div className="flex min-w-0 items-center gap-2">
                  <AgentIcon runner={agent.id} size={18} />
                  <span className="text-body-semibold text-text-primary">{agent.label}</span>
                </div>
                {windows.length > 0 ? (
                  summarize ? (
                    <span className="ms-auto flex flex-wrap justify-end gap-x-2 gap-y-1 text-caption-1-regular tabular-nums text-text-secondary">
                      {windows.map((window) => (
                        <span key={window.label} title={window.label}>
                          {window.label.match(/\(([^)]+)\)$/)?.[1] ?? window.label} · {Math.round(window.remaining_percent)}%
                        </span>
                      ))}
                    </span>
                  ) : !compact ? (
                    <span className="shrink-0 font-mono text-body-2-regular text-text-secondary">
                      {Math.round(windows[0].remaining_percent)}% left
                    </span>
                  ) : null
                ) : (
                  <div className="ms-auto flex shrink-0 items-center gap-1">
                    <StatusDot
                      color={
                        !agent.available || !agent.enabled
                          ? "yellow"
                          : agent.status === "error"
                            ? "yellow"
                            : "indigo"
                      }
                      halo={false}
                    />
                    <span className="text-caption-2-regular text-text-tertiary">
                      {!agent.available
                        ? "Missing"
                        : !agent.enabled
                          ? "Off"
                          : agent.status === "error"
                            ? "Auth"
                            : "Ready"}
                    </span>
                  </div>
                )}
              </div>

              {windows.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {(summarize ? windows.slice(0, 1) : windows).map((w) => (
                    <Meter
                      key={w.label}
                      aria-label={`${agent.label} ${w.label} remaining`}
                      value={Math.round(w.remaining_percent)}
                      maxValue={100}
                      size={compact ? "md" : "lg"}
                      tone={remainingTone(w.remaining_percent)}
                      label={summarize ? undefined : (
                        <span className="text-body-2-regular text-text-secondary">{w.label}</span>
                      )}
                      valueLabel={`${Math.round(w.remaining_percent)}%`}
                    />
                  ))}
                </div>
              ) : agent.note ? (
                <p className="truncate text-caption-2-regular text-text-tertiary" title={agent.note}>
                  {agent.note}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ScrollFade progress={fade.progress} />
    </div>
  );
}

export function AgentLimitsMenu({
  limits,
  loading,
  onRefresh,
  layout,
  sidebarCollapsed,
}: {
  limits: AgentLimit[];
  loading: boolean;
  onRefresh: () => void;
  layout: NavigationLayout;
  sidebarCollapsed: boolean;
}) {
  if (limits.length === 0) return null;

  const usesSidebar = layout === "sidebar";
  const expandSidebarOnDesktop = usesSidebar && !sidebarCollapsed;
  const summary = limits
    .filter((agent) => agent.status === "ok" && agent.windows.length > 0)
    .slice(0, 3)
    .map((agent) => ({
      id: agent.id,
      label: agent.label,
      remaining: Math.round(agent.windows[0].remaining_percent),
    }));

  return (
    <PopoverTrigger>
      <Button
        variant="ghost"
        aria-label={["Agent remaining usage limits", ...summary.map(
          ({ label, remaining }) => `${label} ${remaining}% left`,
        )].join(", ")}
        className={cx(
          "group h-11 min-w-11 px-2 md:h-10 md:min-w-10",
          usesSidebar
            ? cx(
                "rounded-full border border-separator-border bg-background-primary-default px-0 shadow-xs hover:bg-background-primary-hover aria-expanded:border-text-primary",
                expandSidebarOnDesktop && "lg:w-full lg:rounded-xl lg:px-1 lg:focus-visible:ring-offset-0",
                expandSidebarOnDesktop && summary.length > 0 && "lg:[&>span]:w-full lg:[&>span]:px-0",
              )
            : "rounded-lg bg-transparent hover:bg-transparent active:bg-transparent",
        )}
      >
        <RiDashboard3Line
          aria-hidden
          className={cx(
            "size-5 text-foreground-icon-secondary group-hover:text-foreground-icon-primary",
            summary.length > 0 && (expandSidebarOnDesktop ? "lg:hidden" : !usesSidebar && "xl:hidden"),
          )}
        />
        {summary.length > 0 && (!usesSidebar || expandSidebarOnDesktop) && (
          <span aria-hidden className={cx(
            "hidden items-center",
            usesSidebar ? "w-full justify-between gap-px lg:flex" : "gap-3 xl:flex",
          )}>
            {summary.map(({ id, label, remaining }) => (
              <span
                key={id}
                title={`${label} ${remaining}% left`}
                className={cx(
                  "flex items-center text-text-secondary group-hover:text-text-primary",
                  usesSidebar
                    ? "gap-0.5 text-caption-1-medium not-first:border-s not-first:border-separator-border not-first:ps-1"
                    : "gap-1.5 text-body-2-medium",
                )}
              >
                <AgentIcon runner={id} size={usesSidebar ? 12 : 16} />
                <span className="tabular-nums">{remaining}%</span>
                <StatusDot
                  halo={false}
                  color={remaining <= 45 ? "yellow" : "green"}
                  className={cx(
                    usesSidebar ? "size-1.5" : "size-2",
                    remaining > 45 && "bg-accent-500",
                    remaining <= 20 && "bg-text-error-primary",
                  )}
                />
              </span>
            ))}
            {usesSidebar && <RiArrowRightSLine className="size-3 shrink-0 text-foreground-icon-tertiary rtl:rotate-180" />}
          </span>
        )}
      </Button>

      <Popover
        showArrow
        placement={usesSidebar ? "end bottom" : "bottom end"}
        className={cx("p-0", usesSidebar ? "w-80 max-w-[calc(100vw-5.5rem)] rounded-xl" : "w-72")}
        dialogClassName="max-h-[inherit] gap-0 p-0"
      >
        <div className={cx(
          "flex shrink-0 items-center justify-between gap-3 px-5",
          usesSidebar ? "pb-0 pt-2" : "border-b border-separator-border py-4",
        )}>
          <PopoverHeader
            title={<span className="text-headline-semibold">Agent Limits</span>}
            description={usesSidebar ? undefined : "Live quota windows"}
          />
          <Button
            variant="ghost"
            iconOnly
            leadingIcon={RiRefreshLine}
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh agent usage limits"
            title="Refresh agent usage limits"
            className={cx("size-11 rounded-lg bg-transparent text-foreground-icon-secondary hover:bg-background-secondary-hover hover:text-foreground-icon-primary", loading && "motion-safe:[&>svg]:animate-spin")}
          />
        </div>
        <AgentLimitsList limits={limits} compact={usesSidebar} />
      </Popover>
    </PopoverTrigger>
  );
}
