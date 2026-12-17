"use client";

import { useMemo } from "react";
import {
  RiAlertLine,
  RiCheckDoubleLine,
  RiCodeSSlashLine,
  RiCoinLine,
  RiFileList3Line,
  RiFolder3Line,
  RiGitBranchLine,
  RiGitPullRequestLine,
  RiRefreshLine,
  RiRobot2Line,
  RiShieldCheckLine,
  RiSparklingLine,
  RiTerminalBoxLine,
  RiTimeLine,
  RiTokenSwapLine,
} from "@remixicon/react";
import { StatCards, type Stat } from "@/components/application/dashboard/stat-cards";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import {
  STAGES,
  type AgentSetting,
  type DashboardSummary,
  type Stage,
  type WorkspaceSummary,
} from "../types";
import { AgentIcon, agentLabel } from "./AgentIcon";

const STAGE_LABELS: Record<Stage, string> = {
  triage: "Triage",
  brief: "Brief",
  spec: "Spec",
  design: "Design",
  tickets: "Tickets",
  dev: "Dev",
  verification: "Verify",
  delivery: "Delivery",
};

const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  return compactNumber.format(n);
}

function formatUsd(amount: number, estimated = false): string {
  const prefix = estimated ? "~$" : "$";
  if (amount > 0 && amount < 0.01) return `${prefix}<0.01`;
  return `${prefix}${amount.toFixed(2)}`;
}

function formatTimeAgo(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function DashboardView({
  selectedWorkspaces,
  workspaces,
  agentSettings,
  dashboard,
  loading,
  onRefresh,
  onSelectWorkItem,
  onToggleWorkspace,
}: {
  selectedWorkspaces: string[];
  workspaces: WorkspaceSummary[];
  agentSettings: AgentSetting[] | null;
  dashboard: DashboardSummary | null;
  loading: boolean;
  onRefresh: () => void;
  onSelectWorkItem: (itemId: string, workspaceId?: string) => void;
  onToggleWorkspace: (workspaceId: string) => void;
}) {
  const fade = useScrollFade();

  // Always aggregate across ALL registered workspaces from `/api/dashboard`
  const totals = useMemo(() => {
    const list = dashboard?.workspaces ?? [];
    return list.reduce(
      (acc, ws) => ({
        workItems: acc.workItems + ws.work_items_total,
        drafts: acc.drafts + ws.drafts_count,
        archived: acc.archived + ws.archived_count,
        awaitingApproval: acc.awaitingApproval + ws.awaiting_approval_count,
        rewindRequired: acc.rewindRequired + ws.rewind_required_count,
        ticketsTotal: acc.ticketsTotal + ws.tickets_total,
        ticketsDone: acc.ticketsDone + ws.tickets_done,
        ticketsInProgress: acc.ticketsInProgress + ws.tickets_in_progress,
        ticketsAwaitingReview: acc.ticketsAwaitingReview + ws.tickets_awaiting_review,
        ticketsBlocked: acc.ticketsBlocked + ws.tickets_blocked,
        sessionsTotal: acc.sessionsTotal + ws.sessions_total,
        sessionsRunning: acc.sessionsRunning + ws.sessions_running,
        filesChanged: acc.filesChanged + ws.files_changed,
        additions: acc.additions + ws.additions,
        deletions: acc.deletions + ws.deletions,
      }),
      {
        workItems: 0,
        drafts: 0,
        archived: 0,
        awaitingApproval: 0,
        rewindRequired: 0,
        ticketsTotal: 0,
        ticketsDone: 0,
        ticketsInProgress: 0,
        ticketsAwaitingReview: 0,
        ticketsBlocked: 0,
        sessionsTotal: 0,
        sessionsRunning: 0,
        filesChanged: 0,
        additions: 0,
        deletions: 0,
      },
    );
  }, [dashboard]);

  const stageCounts = useMemo(
    () =>
      STAGES.map((stage) => ({
        stage,
        label: STAGE_LABELS[stage],
        count: dashboard?.stage_counts?.[stage] ?? 0,
      })),
    [dashboard],
  );

  const aiUsage = dashboard?.ai_usage ?? null;

  const kpiStats = useMemo<Stat[]>(() => {
    const completionPct = totals.ticketsTotal > 0
      ? Math.round((totals.ticketsDone / totals.ticketsTotal) * 100)
      : 0;
    const gateCount =
      totals.awaitingApproval +
      totals.rewindRequired +
      totals.ticketsBlocked;

    const totalTokens = aiUsage?.totals.total_tokens ?? 0;
    const estCost = aiUsage?.totals.estimated_cost_usd ?? 0;
    const hasEst = aiUsage?.totals.has_estimated_sessions ?? false;
    const features = dashboard?.features_count ?? 0;
    const issues = dashboard?.issues_count ?? 0;
    const delivered = dashboard?.delivered_count ?? 0;

    return [
      {
        icon: RiSparklingLine,
        label: "Active work items",
        value: String(totals.workItems),
        delta: `${features}F · ${issues}I`,
        deltaColor: totals.workItems > 0 ? "lime" : "neutral",
        tone: "blue",
        caption: `${totals.drafts} drafts · ${delivered} in delivery`,
        hint: "Non-draft, non-archived work items across all registered workspaces.",
      },
      {
        icon: RiCheckDoubleLine,
        label: "Ticket completion",
        value: totals.ticketsTotal > 0 ? `${completionPct}%` : "0%",
        delta: `${totals.ticketsDone}/${totals.ticketsTotal}`,
        deltaColor: completionPct >= 50 ? "lime" : "neutral",
        tone: "emerald",
        caption: `${totals.ticketsInProgress} in progress · ${totals.ticketsAwaitingReview} verifying`,
        hint: "Share of implementation tickets marked done across all workspaces.",
      },
      {
        icon: RiShieldCheckLine,
        label: "Gate attention",
        value: String(gateCount),
        delta: gateCount === 0 ? "Clear" : "Action",
        deltaColor: gateCount === 0 ? "lime" : "rose",
        trend: gateCount === 0 ? "down" : "up",
        tone: "orange",
        caption: `${totals.awaitingApproval} awaiting approval · ${totals.ticketsBlocked} blocked`,
        hint: "Work items awaiting gate approval or rewind, plus blocked or failed tickets.",
      },
      {
        icon: RiTokenSwapLine,
        label: "Engineer AI usage",
        value: `${hasEst && totalTokens > 0 ? "~" : ""}${formatTokens(totalTokens)}`,
        delta: formatUsd(estCost, hasEst),
        deltaColor: totalTokens > 0 ? "lime" : "neutral",
        tone: "purple",
        caption: `${totals.sessionsTotal} sessions · ${totals.sessionsRunning} live`,
        hint: "Tokens and estimated cost across all Engineer platform agent sessions.",
      },
    ];
  }, [totals, aiUsage, dashboard]);

  const attentionQueue = useMemo(() => {
    const badgeColorFor = (kind: string): ChipColor => {
      if (kind === "rewind" || kind === "blocked") return "rose";
      if (kind === "gate") return "yellow";
      return "cyan";
    };
    return (dashboard?.attention_queue ?? []).map((entry) => ({
      ...entry,
      badgeColor: badgeColorFor(entry.kind),
    }));
  }, [dashboard]);

  const runnerRows = useMemo(() => {
    const usageByRunner = new Map((aiUsage?.by_runner ?? []).map((r) => [r.runner, r]));
    const statsByRunner = new Map((dashboard?.runners ?? []).map((r) => [r.runner, r]));
    const configured = agentSettings ?? [];
    const seen = new Set<string>();
    const rows: {
      id: string;
      label: string;
      available: boolean;
      enabled: boolean;
      sessions: number;
      running: number;
      messages: number;
      toolCalls: number;
      tokens: number;
      costUsd: number;
    }[] = [];

    for (const agent of configured) {
      seen.add(agent.id);
      const u = usageByRunner.get(agent.id);
      const s = statsByRunner.get(agent.id);
      rows.push({
        id: agent.id,
        label: agent.label,
        available: agent.available,
        enabled: agent.enabled,
        sessions: u?.sessions ?? s?.total_sessions ?? 0,
        running: s?.running_sessions ?? 0,
        messages: u?.messages ?? 0,
        toolCalls: u?.tool_calls ?? 0,
        tokens: u?.total_tokens ?? 0,
        costUsd: u?.cost_usd ?? 0,
      });
    }

    for (const [id, s] of statsByRunner) {
      if (seen.has(id)) continue;
      const u = usageByRunner.get(id);
      rows.push({
        id,
        label: agentLabel(id),
        available: true,
        enabled: true,
        sessions: u?.sessions ?? s.total_sessions,
        running: s.running_sessions,
        messages: u?.messages ?? 0,
        toolCalls: u?.tool_calls ?? 0,
        tokens: u?.total_tokens ?? 0,
        costUsd: u?.cost_usd ?? 0,
      });
    }

    return rows.sort((a, b) => b.tokens - a.tokens || b.sessions - a.sessions);
  }, [agentSettings, aiUsage, dashboard]);

  const maxRunnerTokens = Math.max(1, ...runnerRows.map((r) => r.tokens));
  const maxStageCount = Math.max(1, ...stageCounts.map((s) => s.count));
  const maxDailyTokens = Math.max(1, ...(aiUsage?.daily ?? []).map((d) => d.tokens));
  const recentSessions = (dashboard?.recent_sessions ?? []).slice(0, 8);

  const tokenBreakdown = useMemo(() => {
    const t = aiUsage?.totals;
    if (!t) return [];
    const maxPart = Math.max(1, t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens, t.reasoning_tokens);
    return [
      { label: "Input", value: t.input_tokens, max: maxPart, tone: "accent" as const },
      { label: "Output", value: t.output_tokens, max: maxPart, tone: "success" as const },
      { label: "Cache read", value: t.cache_read_tokens, max: maxPart, tone: "accent" as const },
      { label: "Cache write", value: t.cache_write_tokens, max: maxPart, tone: "warning" as const },
      { label: "Reasoning", value: t.reasoning_tokens, max: maxPart, tone: "warning" as const },
    ];
  }, [aiUsage]);

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      {/* Header bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-separator-border bg-background-primary-default px-4 py-3 sm:px-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h1
              id="engineer-page-title"
              tabIndex={-1}
              className="text-title-2-semibold text-text-primary focus-visible:outline-border-focus-ring"
            >
              Dashboard
            </h1>
            <Chip variant="caption" color="soft">
              All {dashboard?.workspaces.length ?? workspaces.length} workspaces
            </Chip>
          </div>
          <p className="text-body-regular text-text-secondary">
            Playbook throughput, ticket execution health, and Engineer session AI usage.
          </p>
        </div>

        <Button
          size="small"
          variant="secondary"
          leadingIcon={RiRefreshLine}
          isDisabled={loading}
          onClick={onRefresh}
        >
          Refresh
        </Button>
      </div>

      {/* Scrollable dashboard content */}
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto flex max-w-7xl flex-col gap-6">
            {/* Row 1: KPI Stat Cards */}
            <StatCards variant="footer" stats={kpiStats} columns={4} />

            {/* Row 2: Engineer AI Usage Analytics (Token Breakdown + 14-Day Daily Tape) */}
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Token Breakdown */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Session Token Breakdown</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Tokens consumed across Engineer chat &amp; terminal sessions
                      {aiUsage?.totals.has_estimated_sessions ? " (~ includes transcript estimates)" : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Chip variant="caption" color="purple">
                      <RiCoinLine aria-hidden className="me-1 size-3" />
                      {formatUsd(aiUsage?.totals.estimated_cost_usd ?? 0, aiUsage?.totals.has_estimated_sessions)}
                    </Chip>
                  </div>
                </div>

                {!aiUsage || aiUsage.totals.total_sessions === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiTokenSwapLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">
                      No Engineer agent sessions recorded yet.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {tokenBreakdown.map((part) => (
                        <Meter
                          key={part.label}
                          label={part.label}
                          value={part.value}
                          maxValue={part.max}
                          valueLabel={formatTokens(part.value)}
                          size="sm"
                          tone={part.tone}
                        />
                      ))}
                    </div>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-background-secondary-default px-4 py-3 text-caption-1-medium text-text-secondary">
                      <span>{aiUsage.totals.total_messages} messages</span>
                      <span>{aiUsage.totals.total_tool_calls} tool calls</span>
                      <span>{formatTokens(aiUsage.totals.total_tokens)} total tokens</span>
                    </div>
                  </>
                )}
              </div>

              {/* 14-Day Daily Activity Tape */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">14-Day AI Activity</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Daily Engineer session token volume over the last two weeks
                    </p>
                  </div>
                  <Chip variant="caption" color="blue">
                    {aiUsage?.daily.filter((d) => d.sessions > 0).length ?? 0} active days
                  </Chip>
                </div>

                <div className="flex flex-1 items-end gap-1.5 rounded-2xl border border-separator-border bg-background-secondary-default p-4 min-h-36">
                  {(aiUsage?.daily ?? []).map((day) => {
                    const heightPct = day.tokens > 0
                      ? Math.max(12, Math.round((day.tokens / maxDailyTokens) * 100))
                      : 6;
                    return (
                      <div
                        key={day.date}
                        className="group flex flex-1 flex-col items-center justify-end gap-1.5 h-full"
                        title={`${day.date}: ${day.sessions} sessions · ${formatTokens(day.tokens)} tokens · ${formatUsd(day.cost_usd)}`}
                      >
                        <div className="flex w-full flex-1 items-end">
                          <div
                            className={cx(
                              "w-full rounded-full transition-all duration-200",
                              day.tokens > 0
                                ? "bg-accent-500 group-hover:bg-accent-600"
                                : "bg-background-tertiary-default",
                            )}
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span className="text-caption-2-regular text-text-tertiary">
                          {day.date.slice(8)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Row 3: Pipeline Stage Distribution + Ticket Execution & Diff Footprint */}
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Pipeline Stage Distribution */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Playbook Pipeline</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Active work items by stage across all workspaces
                    </p>
                  </div>
                  <Chip variant="caption" color="blue">
                    {totals.workItems} active
                  </Chip>
                </div>

                {totals.workItems === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiFileList3Line aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">
                      No active work items across registered workspaces.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {stageCounts.map((entry) => (
                      <Meter
                        key={entry.stage}
                        label={entry.label}
                        value={entry.count}
                        maxValue={maxStageCount}
                        valueLabel={`${entry.count}`}
                        size="sm"
                        tone={entry.stage === "delivery" ? "success" : "accent"}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* Ticket Execution & Diff Footprint */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Ticket Execution &amp; Code Diff</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Task statuses and worktree changes across active tickets
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Chip variant="caption" color="lime">
                      +{totals.additions}
                    </Chip>
                    <Chip variant="caption" color="rose">
                      -{totals.deletions}
                    </Chip>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <Meter
                    label="Done"
                    variant="dashes"
                    size="sm"
                    tone="success"
                    value={totals.ticketsDone}
                    maxValue={Math.max(1, totals.ticketsTotal)}
                    valueLabel={`${totals.ticketsDone} / ${totals.ticketsTotal}`}
                  />
                  <Meter
                    label="In Progress"
                    variant="dashes"
                    size="sm"
                    tone="accent"
                    value={totals.ticketsInProgress}
                    maxValue={Math.max(1, totals.ticketsTotal)}
                    valueLabel={`${totals.ticketsInProgress}`}
                  />
                  <Meter
                    label="Verification"
                    variant="dashes"
                    size="sm"
                    tone="warning"
                    value={totals.ticketsAwaitingReview}
                    maxValue={Math.max(1, totals.ticketsTotal)}
                    valueLabel={`${totals.ticketsAwaitingReview}`}
                  />
                  <Meter
                    label="Blocked / Failed"
                    variant="dashes"
                    size="sm"
                    tone={totals.ticketsBlocked > 0 ? "error" : "accent"}
                    value={totals.ticketsBlocked}
                    maxValue={Math.max(1, totals.ticketsTotal)}
                    valueLabel={`${totals.ticketsBlocked}`}
                  />
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-background-secondary-default px-4 py-3">
                  <div className="flex items-center gap-2 text-caption-1-medium text-text-secondary">
                    <RiCodeSSlashLine aria-hidden className="size-4 text-foreground-icon-secondary" />
                    <span>{totals.filesChanged} files changed in active worktrees</span>
                  </div>
                  <div className="flex items-center gap-2 text-caption-1-medium text-text-secondary">
                    <RiGitBranchLine aria-hidden className="size-4 text-foreground-icon-secondary" />
                    <span>
                      {dashboard?.tickets_running ?? 0} running · {dashboard?.tickets_merged ?? 0} merged
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Row 4: Attention Queue + Agent Runners Usage */}
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Attention & Gate Queue */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Attention Queue</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Gates awaiting approval, rewinds, and tickets ready for review
                    </p>
                  </div>
                  <Chip variant="caption" color={attentionQueue.length === 0 ? "lime" : "orange"}>
                    {attentionQueue.length} items
                  </Chip>
                </div>

                {attentionQueue.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiShieldCheckLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">
                      All gates and execution queues are clear.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-separator-border overflow-hidden rounded-2xl border border-separator-border">
                    {attentionQueue.slice(0, 6).map((entry) => (
                      <li key={entry.key}>
                        <button
                          type="button"
                          onClick={() => onSelectWorkItem(entry.item_id, entry.workspace)}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-start transition-colors duration-150 hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            {entry.kind === "blocked" || entry.kind === "rewind" ? (
                              <RiAlertLine aria-hidden className="size-4 shrink-0 text-text-error-primary" />
                            ) : (
                              <RiGitPullRequestLine aria-hidden className="size-4 shrink-0 text-accent-500" />
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-body-medium text-text-primary">{entry.title}</p>
                              <p className="truncate text-caption-1-regular text-text-secondary">{entry.subtitle}</p>
                            </div>
                          </div>
                          <Chip variant="caption" color={entry.badgeColor} className="shrink-0">
                            {entry.badge}
                          </Chip>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Agent Runners & Usage */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Agent Runners &amp; Usage</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Token volume, sessions, and estimated cost per runner on Engineer
                    </p>
                  </div>
                  <Chip variant="caption" color="purple">
                    {runnerRows.filter((r) => r.available && r.enabled).length} ready
                  </Chip>
                </div>

                {runnerRows.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiRobot2Line aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">
                      No agent telemetry recorded yet.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {runnerRows.map((runner) => (
                      <div
                        key={runner.id}
                        className="flex flex-col gap-2 rounded-2xl border border-separator-border bg-background-secondary-default p-3.5"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <AgentIcon runner={runner.id} size={16} />
                            <span className="truncate text-body-medium text-text-primary">{runner.label}</span>
                            <StatusDot
                              color={runner.running > 0 ? "green" : runner.available && runner.enabled ? "indigo" : "yellow"}
                              halo={false}
                            />
                            <span className="text-caption-1-regular text-text-secondary">
                              {runner.sessions} sess · {runner.toolCalls} tools
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Chip variant="caption" color="soft">
                              {formatTokens(runner.tokens)} tok
                            </Chip>
                            <Chip variant="caption" color="soft">
                              {formatUsd(runner.costUsd)}
                            </Chip>
                          </div>
                        </div>
                        <Meter
                          aria-label={`${runner.label} token usage`}
                          value={runner.tokens}
                          maxValue={maxRunnerTokens}
                          showValueLabel={false}
                          size="sm"
                          tone={runner.running > 0 ? "success" : "accent"}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Row 5: Cross-Workspace Summary Table + Top/Recent Sessions */}
            <div className="grid gap-6 xl:grid-cols-5">
              {/* Workspaces Table */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 xl:col-span-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Workspaces Summary</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Click a row to toggle its visibility on the Board
                    </p>
                  </div>
                  <Chip variant="caption" color="soft">
                    {dashboard?.workspaces.length ?? workspaces.length} registered
                  </Chip>
                </div>

                {(dashboard?.workspaces.length ?? workspaces.length) === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiFolder3Line aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">No registered workspaces.</p>
                  </div>
                ) : (
                  <Table aria-label="Workspaces summary" size="sm">
                    <TableHeader>
                      <TableColumn isRowHeader>Workspace</TableColumn>
                      <TableColumn>Repos</TableColumn>
                      <TableColumn>Items</TableColumn>
                      <TableColumn>Tickets</TableColumn>
                      <TableColumn>Gates</TableColumn>
                      <TableColumn>Sessions</TableColumn>
                    </TableHeader>
                    <TableBody>
                      {(dashboard?.workspaces ?? []).map((ws) => {
                        const attention = ws.awaiting_approval_count + ws.rewind_required_count + ws.tickets_blocked;
                        const isSelected = selectedWorkspaces.includes(ws.id);
                        return (
                          <TableRow key={ws.id} onAction={() => onToggleWorkspace(ws.id)}>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <StatusDot
                                  color={isSelected ? "green" : ws.missing_targets_count > 0 ? "yellow" : "indigo"}
                                  halo={false}
                                />
                                <span className="font-mono text-body-medium text-text-primary">{ws.id}</span>
                                {isSelected && (
                                  <Chip variant="caption" color="blue">
                                    Selected
                                  </Chip>
                                )}
                              </div>
                            </TableCell>
                            <TableCell>
                              <span className="text-body-regular text-text-secondary">
                                {ws.targets_count}
                                {ws.missing_targets_count > 0 && (
                                  <span className="ms-1 text-text-error-primary">({ws.missing_targets_count} missing)</span>
                                )}
                              </span>
                            </TableCell>
                            <TableCell>
                              <span className="text-body-medium text-text-primary">{ws.work_items_total}</span>
                            </TableCell>
                            <TableCell>
                              <span className="text-body-regular text-text-secondary">
                                {ws.tickets_done}/{ws.tickets_total}
                              </span>
                            </TableCell>
                            <TableCell>
                              <Chip variant="caption" color={attention > 0 ? "orange" : "lime"}>
                                {attention > 0 ? `${attention} pending` : "Clear"}
                              </Chip>
                            </TableCell>
                            <TableCell>
                              <span className="text-body-regular text-text-secondary">
                                {ws.sessions_total}
                                {ws.sessions_running > 0 && (
                                  <span className="ms-1 text-status-lime-text">({ws.sessions_running} live)</span>
                                )}
                              </span>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>

              {/* Recent / Top Sessions */}
              <div className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 xl:col-span-2">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-headline-medium text-text-primary">Top &amp; Recent Sessions</h2>
                    <p className="text-caption-1-regular text-text-secondary">
                      Highest-token and latest Engineer sessions
                    </p>
                  </div>
                  <RiTimeLine aria-hidden className="size-4 text-foreground-icon-tertiary" />
                </div>

                {(aiUsage?.top_sessions.length ?? 0) === 0 && recentSessions.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default p-6 text-center">
                    <RiTerminalBoxLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
                    <p className="text-body-regular text-text-secondary">
                      No agent sessions recorded yet.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-separator-border overflow-hidden rounded-2xl border border-separator-border">
                    {(aiUsage?.top_sessions.length ? aiUsage.top_sessions : recentSessions.map((s) => ({
                      session_id: s.id,
                      workspace: s.workspace,
                      work_item_id: s.work_item_id,
                      work_item_title: s.work_item_title,
                      runner: s.runner,
                      mode: s.mode,
                      model: null,
                      messages: 0,
                      tool_calls: 0,
                      total_tokens: 0,
                      cost_usd: 0,
                      is_estimated: false,
                      created_at: s.created_at,
                    }))).map((session) => (
                      <li key={session.session_id}>
                        <button
                          type="button"
                          onClick={() => {
                            if (session.work_item_id) {
                              onSelectWorkItem(session.work_item_id, session.workspace);
                            }
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-start transition-colors duration-150 hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <AgentIcon runner={session.runner} size={16} />
                            <div className="min-w-0">
                              <p className="truncate text-body-medium text-text-primary">
                                {session.work_item_title || session.work_item_id}
                              </p>
                              <p className="truncate text-caption-1-regular text-text-secondary">
                                {session.workspace} · {session.mode}
                                {session.messages > 0 ? ` · ${session.messages} msgs` : ""}
                                {" · "}{formatTimeAgo(session.created_at)}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Chip variant="caption" color="soft">
                              {session.is_estimated && session.total_tokens > 0 ? "~" : ""}
                              {formatTokens(session.total_tokens)} tok
                            </Chip>
                            {session.cost_usd > 0 && (
                              <Chip variant="caption" color="purple">
                                {formatUsd(session.cost_usd, session.is_estimated)}
                              </Chip>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
        <ScrollFade progress={fade.progress} />
      </div>
    </section>
  );
}
