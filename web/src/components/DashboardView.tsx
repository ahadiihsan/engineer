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
  RiRobot2Line,
  RiShieldCheckLine,
  RiSparklingLine,
  RiTerminalBoxLine,
  RiTimeLine,
  RiTokenSwapLine,
} from "@remixicon/react";
import {
  STAGES,
  type AgentSetting,
  type DashboardAttention,
  type DashboardSession,
  type DashboardSummary,
  type SessionUsageRow,
  type Stage,
  type WorkspaceSummary,
} from "../types";
import { AgentIcon, agentLabel } from "./AgentIcon";
import { Meter } from "../dashboard/Meter";
import { Panel, PanelEmpty } from "../dashboard/Panel";
import { StatCards, type Stat } from "../dashboard/StatCards";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { StatusMark, type State } from "@/ds/Status";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/ds/Table";
import { Tag, type TagTone } from "@/ds/Tag";
import { cx } from "@/ds/cx";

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

const ATTENTION_ROWS = 6;
const MIN_ACTIVE_BAR_PERCENT = 12;
const EMPTY_BAR_PERCENT = 6;
const LIST_ROW =
  "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-start outline-none transition-[background-color] duration-150 hover:bg-ink/6 focus-visible:inset-ring-2 focus-visible:inset-ring-ink";

/** A blocked ticket or a rewind is a failure; a gate waits on the reader; the rest only names what is ready. */
function attentionTone(kind: DashboardAttention["kind"]): TagTone {
  if (kind === "rewind" || kind === "blocked") return "fail";
  if (kind === "gate") return "strong";
  return "outline";
}

function runnerState(runner: { running: number; available: boolean; enabled: boolean }): State {
  if (runner.running > 0) return "live";
  return runner.available && runner.enabled ? "done" : "idle";
}

/** A recent session in the shape of a usage row, for when no usage has been recorded. */
function asUsageSession(session: DashboardSession): SessionUsageRow {
  return {
    session_id: session.id,
    workspace: session.workspace,
    work_item_id: session.work_item_id,
    work_item_title: session.work_item_title,
    runner: session.runner,
    mode: session.mode,
    model: null,
    messages: 0,
    tool_calls: 0,
    total_tokens: 0,
    cost_usd: 0,
    is_estimated: false,
    created_at: session.created_at,
  };
}

export function DashboardView({
  selectedWorkspaces,
  workspaces,
  agentSettings,
  dashboard,
  onSelectWorkItem,
  onToggleWorkspace,
}: {
  selectedWorkspaces: string[];
  workspaces: WorkspaceSummary[];
  agentSettings: AgentSetting[] | null;
  dashboard: DashboardSummary | null;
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
        note: `${totals.drafts} drafts · ${delivered} in delivery`,
        hint: "Non-draft, non-archived work items across all registered workspaces.",
      },
      {
        icon: RiCheckDoubleLine,
        label: "Ticket completion",
        value: totals.ticketsTotal > 0 ? `${completionPct}%` : "0%",
        delta: `${totals.ticketsDone}/${totals.ticketsTotal}`,
        note: `${totals.ticketsInProgress} in progress · ${totals.ticketsAwaitingReview} verifying`,
        hint: "Share of implementation tickets marked done across all workspaces.",
      },
      {
        icon: RiShieldCheckLine,
        label: "Gate attention",
        value: String(gateCount),
        delta: gateCount === 0 ? "Clear" : "Action",
        deltaTone: gateCount === 0 ? "soft" : "strong",
        note: `${totals.awaitingApproval} awaiting approval · ${totals.ticketsBlocked} blocked`,
        hint: "Work items awaiting gate approval or rewind, plus blocked or failed tickets.",
      },
      {
        icon: RiTokenSwapLine,
        label: "Engineer AI usage",
        value: `${hasEst && totalTokens > 0 ? "~" : ""}${formatTokens(totalTokens)}`,
        delta: formatUsd(estCost, hasEst),
        note: `${totals.sessionsTotal} sessions · ${totals.sessionsRunning} live`,
        hint: "Tokens and estimated cost across all Engineer platform agent sessions.",
      },
    ];
  }, [totals, aiUsage, dashboard]);

  const attentionQueue = useMemo(() => {
    return (dashboard?.attention_queue ?? []).map((entry) => ({
      ...entry,
      tone: attentionTone(entry.kind),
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
        // The settings list every agent ecplane can start; an older one only has its history.
        available: agentSettings === null,
        enabled: agentSettings === null,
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
      { label: "Input", value: t.input_tokens, max: maxPart },
      { label: "Output", value: t.output_tokens, max: maxPart },
      { label: "Cache read", value: t.cache_read_tokens, max: maxPart },
      { label: "Cache write", value: t.cache_write_tokens, max: maxPart },
      { label: "Reasoning", value: t.reasoning_tokens, max: maxPart },
    ];
  }, [aiUsage]);

  const hasEstimates = aiUsage?.totals.has_estimated_sessions ?? false;
  const workspaceCount = dashboard?.workspaces.length ?? workspaces.length;
  const ticketsMax = Math.max(1, totals.ticketsTotal);
  const sessions = aiUsage?.top_sessions.length ? aiUsage.top_sessions : recentSessions.map(asUsageSession);

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto p-3 @lg/shell:px-4">
          <div className="mx-auto flex max-w-7xl flex-col gap-6">
            <StatCards stats={kpiStats} />

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel
                title="Session Token Breakdown"
                description={`Tokens consumed across Engineer agent sessions${hasEstimates ? " (~ includes transcript estimates)" : ""}`}
                action={
                  <Tag tone="outline">
                    <RiCoinLine aria-hidden className="size-3" />
                    {formatUsd(aiUsage?.totals.estimated_cost_usd ?? 0, hasEstimates)}
                  </Tag>
                }
              >
                {!aiUsage || aiUsage.totals.total_sessions === 0 ? (
                  <PanelEmpty icon={RiTokenSwapLine}>No Engineer agent sessions recorded yet.</PanelEmpty>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {tokenBreakdown.map((part) => (
                        <Meter
                          key={part.label}
                          label={part.label}
                          value={part.value}
                          maxValue={part.max}
                          valueText={formatTokens(part.value)}
                        />
                      ))}
                    </div>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-card bg-ground px-4 py-3 text-caption tabular-nums text-ink-soft">
                      <span>{aiUsage.totals.total_messages} messages</span>
                      <span>{aiUsage.totals.total_tool_calls} tool calls</span>
                      <span>{formatTokens(aiUsage.totals.total_tokens)} total tokens</span>
                    </div>
                  </>
                )}
              </Panel>

              <Panel
                title="14-Day AI Activity"
                description="Daily Engineer session token volume over the last two weeks"
                action={<Tag tone="outline">{aiUsage?.daily.filter((d) => d.sessions > 0).length ?? 0} active days</Tag>}
              >
                <div className="flex min-h-36 flex-1 items-end gap-1.5 rounded-card border border-line bg-ground p-4">
                  {(aiUsage?.daily ?? []).map((day) => {
                    const heightPct =
                      day.tokens > 0
                        ? Math.max(MIN_ACTIVE_BAR_PERCENT, Math.round((day.tokens / maxDailyTokens) * 100))
                        : EMPTY_BAR_PERCENT;
                    return (
                      <div
                        key={day.date}
                        className="group flex h-full flex-1 flex-col items-center justify-end gap-1.5"
                        title={`${day.date}: ${day.sessions} sessions · ${formatTokens(day.tokens)} tokens · ${formatUsd(day.cost_usd)}`}
                      >
                        <div className="flex w-full flex-1 items-end">
                          <div
                            className={cx(
                              "w-full rounded-full transition-[height,background-color] duration-200 ease-out",
                              day.tokens > 0 ? "bg-ink/70 group-hover:bg-ink" : "bg-ink/8",
                            )}
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span className="text-micro font-normal tabular-nums text-ink-soft">{day.date.slice(8)}</span>
                      </div>
                    );
                  })}
                </div>
              </Panel>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel
                title="Playbook Pipeline"
                description="Active work items by stage across all workspaces"
                action={<Tag tone="outline">{totals.workItems} active</Tag>}
              >
                {totals.workItems === 0 ? (
                  <PanelEmpty icon={RiFileList3Line}>No active work items across registered workspaces.</PanelEmpty>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {stageCounts.map((entry) => (
                      <Meter
                        key={entry.stage}
                        label={entry.label}
                        value={entry.count}
                        maxValue={maxStageCount}
                        valueText={`${entry.count}`}
                      />
                    ))}
                  </div>
                )}
              </Panel>

              <Panel
                title="Ticket Execution & Code Diff"
                description="Task statuses and worktree changes across active tickets"
                action={
                  <>
                    <Tag>+{totals.additions}</Tag>
                    <Tag>-{totals.deletions}</Tag>
                  </>
                }
              >
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <Meter
                    label="Done"
                    variant="dashes"
                    tone="quiet"
                    value={totals.ticketsDone}
                    maxValue={ticketsMax}
                    valueText={`${totals.ticketsDone} / ${totals.ticketsTotal}`}
                  />
                  <Meter
                    label="In Progress"
                    variant="dashes"
                    tone="quiet"
                    value={totals.ticketsInProgress}
                    maxValue={ticketsMax}
                    valueText={`${totals.ticketsInProgress}`}
                  />
                  <Meter
                    label="Verification"
                    variant="dashes"
                    value={totals.ticketsAwaitingReview}
                    maxValue={ticketsMax}
                    valueText={`${totals.ticketsAwaitingReview}`}
                  />
                  <Meter
                    label="Blocked / Failed"
                    variant="dashes"
                    tone="fail"
                    value={totals.ticketsBlocked}
                    maxValue={ticketsMax}
                    valueText={`${totals.ticketsBlocked}`}
                  />
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-card bg-ground px-4 py-3">
                  <div className="flex items-center gap-2 text-caption text-ink-soft">
                    <RiCodeSSlashLine aria-hidden className="size-4" />
                    <span>{totals.filesChanged} files changed in active worktrees</span>
                  </div>
                  <div className="flex items-center gap-2 text-caption text-ink-soft">
                    <RiGitBranchLine aria-hidden className="size-4" />
                    <span>
                      {dashboard?.tickets_running ?? 0} running · {dashboard?.tickets_merged ?? 0} merged
                    </span>
                  </div>
                </div>
              </Panel>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Panel
                title="Attention Queue"
                description="Gates awaiting approval, rewinds, and tickets ready for review"
                action={<Tag tone={attentionQueue.length === 0 ? "soft" : "strong"}>{attentionQueue.length} items</Tag>}
              >
                {attentionQueue.length === 0 ? (
                  <PanelEmpty icon={RiShieldCheckLine}>All gates and execution queues are clear.</PanelEmpty>
                ) : (
                  <ul className="divide-y divide-line overflow-hidden rounded-card border border-line">
                    {attentionQueue.slice(0, ATTENTION_ROWS).map((entry) => (
                      <li key={entry.key}>
                        <button type="button" onClick={() => onSelectWorkItem(entry.item_id, entry.workspace)} className={LIST_ROW}>
                          <div className="flex min-w-0 items-center gap-3">
                            {entry.kind === "blocked" || entry.kind === "rewind" ? (
                              <RiAlertLine aria-hidden className="size-4 shrink-0 text-fail" />
                            ) : (
                              <RiGitPullRequestLine aria-hidden className="size-4 shrink-0 text-ink" />
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-label text-ink">{entry.title}</p>
                              <p className="truncate text-caption font-normal text-ink-soft">{entry.subtitle}</p>
                            </div>
                          </div>
                          <Tag tone={entry.tone}>{entry.badge}</Tag>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title="Agent Runners & Usage"
                description="Token volume, sessions, and estimated cost per runner on Engineer"
                action={<Tag tone="outline">{runnerRows.filter((r) => r.available && r.enabled).length} ready</Tag>}
              >
                {runnerRows.length === 0 ? (
                  <PanelEmpty icon={RiRobot2Line}>No agent telemetry recorded yet.</PanelEmpty>
                ) : (
                  <div className="flex flex-col gap-3">
                    {runnerRows.map((runner) => (
                      <div key={runner.id} className="flex flex-col gap-2 rounded-card border border-line bg-ground p-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <AgentIcon runner={runner.id} size={16} />
                            <span className="truncate text-label text-ink">{runner.label}</span>
                            <StatusMark state={runnerState(runner)} />
                            <span className="text-caption font-normal tabular-nums text-ink-soft">
                              {runner.sessions} sess · {runner.toolCalls} tools
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Tag>{formatTokens(runner.tokens)} tok</Tag>
                            <Tag>{formatUsd(runner.costUsd)}</Tag>
                          </div>
                        </div>
                        <Meter
                          label={`${runner.label} token usage`}
                          isLabelHidden
                          value={runner.tokens}
                          maxValue={maxRunnerTokens}
                          valueText={`${formatTokens(runner.tokens)} tokens`}
                          tone={runner.running > 0 ? "ink" : "quiet"}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </div>

            <div className="grid gap-6 xl:grid-cols-5">
              <Panel
                title="Workspaces Summary"
                description="Click a row to toggle its visibility on the Board"
                action={<Tag>{workspaceCount} registered</Tag>}
                className="xl:col-span-3"
              >
                {workspaceCount === 0 ? (
                  <PanelEmpty icon={RiFolder3Line}>No registered workspaces.</PanelEmpty>
                ) : (
                  <Table label="Workspaces summary">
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
                          <TableRow key={ws.id} onAction={() => onToggleWorkspace(ws.id)} className="cursor-pointer">
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <StatusMark state={isSelected ? "done" : ws.missing_targets_count > 0 ? "attention" : "idle"} />
                                <span className="font-mono text-label text-ink">{ws.id}</span>
                                {isSelected && <Tag tone="outline">Selected</Tag>}
                              </div>
                            </TableCell>
                            <TableCell>
                              <span className="text-body text-ink-soft">
                                {ws.targets_count}
                                {ws.missing_targets_count > 0 && (
                                  <span className="ms-1 text-fail">({ws.missing_targets_count} missing)</span>
                                )}
                              </span>
                            </TableCell>
                            <TableCell>
                              <span className="text-label text-ink">{ws.work_items_total}</span>
                            </TableCell>
                            <TableCell>
                              <span className="text-body text-ink-soft">
                                {ws.tickets_done}/{ws.tickets_total}
                              </span>
                            </TableCell>
                            <TableCell>
                              <Tag tone={attention > 0 ? "strong" : "soft"}>
                                {attention > 0 ? `${attention} pending` : "Clear"}
                              </Tag>
                            </TableCell>
                            <TableCell>
                              <span className="text-body text-ink-soft">
                                {ws.sessions_total}
                                {ws.sessions_running > 0 && (
                                  <span className="ms-1 text-ink">({ws.sessions_running} live)</span>
                                )}
                              </span>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </Panel>

              <Panel
                title="Top & Recent Sessions"
                description="Highest-token and latest Engineer sessions"
                action={<RiTimeLine aria-hidden className="size-4 text-ink-soft" />}
                className="xl:col-span-2"
              >
                {sessions.length === 0 ? (
                  <PanelEmpty icon={RiTerminalBoxLine}>No agent sessions recorded yet.</PanelEmpty>
                ) : (
                  <ul className="divide-y divide-line overflow-hidden rounded-card border border-line">
                    {sessions.map((session) => (
                      <li key={[session.workspace, session.work_item_id, session.session_id].join("/")}>
                        <button
                          type="button"
                          onClick={() => {
                            if (session.work_item_id) {
                              onSelectWorkItem(session.work_item_id, session.workspace);
                            }
                          }}
                          className={LIST_ROW}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <AgentIcon runner={session.runner} size={16} />
                            <div className="min-w-0">
                              <p className="truncate text-label text-ink">
                                {session.work_item_title || session.work_item_id}
                              </p>
                              <p className="truncate text-caption font-normal text-ink-soft">
                                {session.workspace} · {session.mode}
                                {session.messages > 0 ? ` · ${session.messages} msgs` : ""}
                                {" · "}{formatTimeAgo(session.created_at)}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Tag>
                              {session.is_estimated && session.total_tokens > 0 ? "~" : ""}
                              {formatTokens(session.total_tokens)} tok
                            </Tag>
                            {session.cost_usd > 0 && (
                              <Tag tone="outline">{formatUsd(session.cost_usd, session.is_estimated)}</Tag>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          </div>
        </div>
        <ScrollFade progress={fade.progress} on="ground" />
      </div>
    </section>
  );
}
