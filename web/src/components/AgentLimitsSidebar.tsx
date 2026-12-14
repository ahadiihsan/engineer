"use client";

import { RiDashboard3Line, RiRefreshLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Meter, type MeterTone } from "@/components/base/meter/meter";
import { Popover, PopoverHeader, PopoverTrigger } from "@/components/base/popover/popover";
import { cx } from "@/utils/cx";
import type { AgentLimit } from "../types";
import { AgentIcon } from "./AgentIcon";

function remainingTone(remaining: number): MeterTone {
  if (remaining <= 20) return "error";
  if (remaining <= 45) return "warning";
  return "success";
}

function AgentLimitsList({
  limits,
  loading,
  onRefresh,
}: {
  limits: AgentLimit[];
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-caption-1-semibold text-text-secondary">Agent Limits</span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh agent usage limits"
          title="Refresh agent usage limits"
          className={cx(
            "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors hover:bg-background-secondary-hover hover:text-foreground-icon-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
            loading && "animate-spin",
          )}
        >
          <RiRefreshLine aria-hidden className="size-3.5" />
        </button>
      </div>

      <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto pe-0.5">
        {limits.map((agent) => (
          <div
            key={agent.id}
            className="flex flex-col gap-1.5 rounded-xl border border-separator-border bg-background-secondary-default px-2.5 py-2"
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <AgentIcon runner={agent.id} size={14} />
                <span className="truncate text-caption-1-medium text-text-primary">{agent.label}</span>
              </div>
              {agent.status === "ok" && agent.windows.length > 0 ? (
                <span className="shrink-0 font-mono text-caption-2-medium text-text-secondary">
                  {Math.round(agent.windows[0].remaining_percent)}% left
                </span>
              ) : (
                <div className="flex shrink-0 items-center gap-1">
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

            {agent.status === "ok" && agent.windows.length > 0 ? (
              <div className="flex flex-col gap-1">
                {agent.windows.slice(0, 4).map((w) => (
                  <Meter
                    key={w.label}
                    aria-label={`${agent.label} ${w.label} remaining`}
                    value={Math.round(w.remaining_percent)}
                    maxValue={100}
                    size="sm"
                    tone={remainingTone(w.remaining_percent)}
                    label={
                      <span className="text-caption-2-regular text-text-tertiary">{w.label}</span>
                    }
                    valueLabel={`${Math.round(w.remaining_percent)}%`}
                  />
                ))}
              </div>
            ) : agent.note ? (
              <p className="truncate text-caption-2-regular text-text-tertiary" title={agent.note}>
                {agent.note}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AgentLimitsSidebar({
  limits,
  loading,
  collapsed,
  onRefresh,
}: {
  limits: AgentLimit[];
  loading: boolean;
  collapsed: boolean;
  onRefresh: () => void;
}) {
  if (limits.length === 0) return null;

  const lowestRemaining = limits
    .flatMap((a) => (a.status === "ok" ? a.windows : []))
    .reduce<number | null>((min, w) => (min === null ? w.remaining_percent : Math.min(min, w.remaining_percent)), null);

  return (
    <div className="hidden shrink-0 border-t border-separator-border p-2 sm:block">
      {/* Compact popover trigger when collapsed (or on sm..lg) */}
      <div className={cx(!collapsed && "lg:hidden", "flex justify-center")}>
        <PopoverTrigger>
          <Button
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Agent remaining usage limits"
            title={
              lowestRemaining !== null
                ? `Agent limits (lowest ${Math.round(lowestRemaining)}% left)`
                : "Agent usage limits"
            }
            leadingIcon={RiDashboard3Line}
          />
          <Popover placement="right bottom" className="w-72 p-3">
            <PopoverHeader
              title="Agent Remaining Limits"
              description="Live quota windows across configured agents"
            />
            <div className="mt-2">
              <AgentLimitsList limits={limits} loading={loading} onRefresh={onRefresh} />
            </div>
          </Popover>
        </PopoverTrigger>
      </div>

      {/* Expanded inline list on lg when sidebar is not collapsed */}
      {!collapsed && (
        <div className="hidden lg:block">
          <div className="mb-1 flex items-center justify-between px-1">
            {lowestRemaining !== null && (
              <Chip variant="caption" color={lowestRemaining <= 20 ? "rose" : lowestRemaining <= 45 ? "yellow" : "lime"}>
                Min {Math.round(lowestRemaining)}% left
              </Chip>
            )}
          </div>
          <AgentLimitsList limits={limits} loading={loading} onRefresh={onRefresh} />
        </div>
      )}
    </div>
  );
}
