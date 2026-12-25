import { RiArrowRightSLine, RiDashboard3Line, RiRefreshLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Meter } from "@/ds/Meter";
import { Popover } from "@/ds/Popover";
import { focusRing } from "@/ds/styles";
import type { AgentLimit } from "../types";
import { AgentIcon } from "./AgentIcon";

/** At or below this share, a limit is shown as nearly used up. */
const LOW_PERCENT = 20;
/** More than this does not fit in the menu button. */
const MAX_IN_BUTTON = 3;

type Place = "topbar" | "sidebar" | "rail";

const BUTTON_LOOKS: Record<Place, string> = {
  topbar: "h-10 min-w-10 rounded-control px-2",
  sidebar: "h-10 w-full rounded-card border border-line bg-surface px-1.5 shadow-rest data-hovered:border-line-strong",
  rail: "size-10 rounded-full border border-line bg-surface shadow-rest data-hovered:border-line-strong",
};

const windowsOf = (agent: AgentLimit) => (agent.status === "ok" ? agent.windows : []);

function agentState({ available, enabled, status }: AgentLimit): string {
  if (!available) return "Not installed";
  if (!enabled) return "Off";
  return status === "error" ? "Can't read limits" : "Ready";
}

function LimitsSummary({ agents, place }: { agents: AgentLimit[]; place: Place }) {
  return (
    <span aria-hidden className={cx("items-center", place === "topbar" ? "hidden gap-3 xl:flex" : "flex w-full justify-between")}>
      {agents.map(({ id, windows: [{ remaining_percent: left }] }) => (
        <span key={id} className={cx("flex items-center", place === "topbar" ? "gap-1.5 text-compact" : "gap-1 text-caption")}>
          <AgentIcon runner={id} size={place === "topbar" ? 16 : 14} />
          <span className={cx("tabular-nums", left <= LOW_PERCENT && "text-fail")}>{Math.round(left)}%</span>
        </span>
      ))}
      {place === "sidebar" && <RiArrowRightSLine className="size-3.5 shrink-0 rtl:rotate-180" />}
    </span>
  );
}

function LimitsList({ limits }: { limits: AgentLimit[] }) {
  return (
    <ul aria-label="Agent limits" className="flex flex-col gap-5">
      {limits.map((agent) => {
        const windows = windowsOf(agent);
        return (
          <li key={agent.id} className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <AgentIcon runner={agent.id} size={18} />
              <span className="text-label">{agent.label}</span>
              {windows.length === 0 && <span className="ms-auto text-caption text-ink-soft">{agentState(agent)}</span>}
            </div>
            {windows.map(({ label, remaining_percent: left }) => (
              <Meter
                key={label}
                owner={agent.label}
                label={label}
                value={Math.round(left)}
                valueText={`${Math.round(left)}% left`}
                isLow={left <= LOW_PERCENT}
              />
            ))}
            {windows.length === 0 && agent.note && <p className="text-caption text-ink-soft wrap-anywhere">{agent.note}</p>}
          </li>
        );
      })}
    </ul>
  );
}

interface AgentLimitsMenuProps {
  limits: AgentLimit[];
  isLoading: boolean;
  onRefresh: () => void;
  place: Place;
}

/** How much each agent can still be used. */
export function AgentLimitsMenu({ limits, isLoading, onRefresh, place }: AgentLimitsMenuProps) {
  if (limits.length === 0) return null;

  const summary = limits.filter((agent) => windowsOf(agent).length > 0).slice(0, MAX_IN_BUTTON);
  const hasSummary = summary.length > 0 && place !== "rail";
  const name = [
    "Agent limits",
    ...summary.map(({ label, windows: [first] }) => `${label} ${Math.round(first.remaining_percent)}% left`),
  ].join(", ");

  return (
    <Popover
      title="Agent limits"
      placement={place === "topbar" ? "bottom end" : "end bottom"}
      action={<IconButton icon={RiRefreshLine} label="Refresh agent limits" isPending={isLoading} onPress={onRefresh} />}
      trigger={
        <AriaButton
          className={cx(
            "flex shrink-0 cursor-pointer items-center justify-center text-ink-soft transition-colors duration-150 data-hovered:text-ink",
            BUTTON_LOOKS[place],
            focusRing,
          )}
        >
          <span className="sr-only">{name}</span>
          {/* Without room for the numbers, the icon stands in for them. */}
          <RiDashboard3Line
            aria-hidden
            className={cx("size-5", hasSummary && (place === "topbar" ? "xl:hidden" : "hidden"))}
          />
          {hasSummary && <LimitsSummary agents={summary} place={place} />}
        </AriaButton>
      }
    >
      <LimitsList limits={limits} />
    </Popover>
  );
}
