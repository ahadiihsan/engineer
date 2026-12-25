import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  RiCheckLine,
  RiCloseLine,
  RiExternalLinkLine,
  RiRefreshLine,
  RiSubtractLine,
  RiTimeLine,
} from "@remixicon/react";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control";
import { Spinner } from "@/components/base/spinner/spinner";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type {
  PullRequestCheck,
  PullRequestConversationEntry,
  PullRequestDetail,
  PullRequestSummary,
} from "../types";
import type { PullRequestsState } from "../utils/usePullRequests";
import { DiffFileSection } from "./DiffReviewPane";
import { PullRequestIcon, pullRequestVisual } from "./PullRequestLinks";
import { RichMarkdown } from "./RichMarkdown";

/** Files past this many changed lines start collapsed so large pull requests stay responsive. */
const EXPANDED_LINE_BUDGET = 2000;

const STATE_CHIP: Record<PullRequestSummary["state"], { label: string; color: ChipColor }> = {
  open: { label: "Open", color: "lime" },
  draft: { label: "Draft", color: "neutral" },
  merged: { label: "Merged", color: "purple" },
  closed: { label: "Closed", color: "rose" },
};

const REVIEW_LABEL: Record<string, string> = {
  approved: "approved these changes",
  changes_requested: "requested changes",
  commented: "reviewed",
  dismissed: "left a review that was dismissed",
};

const REVIEW_DECISION: Record<string, { label: string; color: ChipColor }> = {
  approved: { label: "Approved", color: "lime" },
  changes_requested: { label: "Changes requested", color: "rose" },
  review_required: { label: "Review required", color: "yellow" },
};

const CHECK_VISUAL: Record<
  PullRequestCheck["state"],
  { label: string; Icon: typeof RiCheckLine; tone: string }
> = {
  success: { label: "Passed", Icon: RiCheckLine, tone: "text-status-lime-text" },
  failure: { label: "Failed", Icon: RiCloseLine, tone: "text-status-rose-text" },
  pending: { label: "Pending", Icon: RiTimeLine, tone: "text-status-yellow-text" },
  neutral: { label: "Skipped", Icon: RiSubtractLine, tone: "text-text-tertiary" },
};

const LINK_CLASS =
  "rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-border-focus-ring";

function formatTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function pullRequestKey(pr: Pick<PullRequestSummary, "repo" | "number">): string {
  return `${pr.repo}#${pr.number}`;
}

function ExternalLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cx(LINK_CLASS, className)}>
      {children}
    </a>
  );
}

function ScrollRegion({ children }: { children: ReactNode }) {
  const fade = useScrollFade();
  return (
    <div className="relative h-full min-h-0">
      <ScrollFade progress={fade.progress} />
      <div onScroll={fade.onScroll} className="h-full overflow-y-auto">
        {children}
      </div>
    </div>
  );
}

function Message({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-10 text-center">
      <PullRequestIcon className="size-6 text-foreground-icon-quaternary" />
      {title && <p className="text-body-medium text-text-primary">{title}</p>}
      <div className="text-body-2-regular text-text-secondary">{children}</div>
    </div>
  );
}

function Omitted({ count, noun, url }: { count: number; noun: string; url: string }) {
  if (count === 0) return null;
  return (
    <p className="px-3.5 py-3 text-caption-1-regular text-text-tertiary">
      {count} more {noun} not shown.{" "}
      <ExternalLink href={url} className="text-text-secondary underline">
        View on GitHub
      </ExternalLink>
    </p>
  );
}

function ConversationItem({
  author,
  action,
  time,
  url,
  children,
}: {
  author: string;
  action: string;
  time: string;
  url: string;
  children?: ReactNode;
}) {
  return (
    <article className="border-b border-separator-border px-3.5 py-3 last:border-b-0">
      <p className="text-caption-1-regular text-text-secondary">
        <bdi className="text-caption-1-medium text-text-primary">{author}</bdi> {action}{" "}
        <ExternalLink href={url} className="text-text-tertiary">
          {formatTime(time)}
        </ExternalLink>
      </p>
      {children}
    </article>
  );
}

function ConversationEntry({
  entry,
  theme,
}: {
  entry: PullRequestConversationEntry;
  theme: "light" | "dark";
}) {
  const action = entry.review_state
    ? (REVIEW_LABEL[entry.review_state] ?? "reviewed")
    : "commented";
  return (
    <ConversationItem author={entry.author} action={action} time={entry.created_at} url={entry.url}>
      {entry.body.trim() && (
        <div className="mt-2">
          <RichMarkdown content={entry.body} theme={theme} stripLeadingH1={false} />
        </div>
      )}
      {entry.inline_comments.items.map((comment) => (
        <div
          key={comment.url}
          className="mt-2 rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2"
        >
          <ExternalLink
            href={comment.url}
            className="font-mono text-caption-1-regular break-all text-text-secondary"
          >
            <span dir="ltr">
              {comment.path}
              {comment.line != null && `:${comment.line}`}
            </span>
          </ExternalLink>
          <div className="mt-1">
            <RichMarkdown content={comment.body} theme={theme} stripLeadingH1={false} />
          </div>
        </div>
      ))}
      <Omitted count={entry.inline_comments.omitted} noun="inline comments" url={entry.url} />
    </ConversationItem>
  );
}

function PullRequestDetailView({
  detail,
  theme,
}: {
  detail: PullRequestDetail;
  theme: "light" | "dark";
}) {
  const { Icon } = pullRequestVisual(detail);
  const chip = STATE_CHIP[detail.state];
  const decision = detail.review_decision ? REVIEW_DECISION[detail.review_decision] : undefined;
  const files = useMemo(() => {
    let lines = 0;
    return detail.files.items.map((file) => {
      lines += file.additions + file.deletions;
      return { file, defaultOpen: lines <= EXPANDED_LINE_BUDGET };
    });
  }, [detail.files.items]);

  return (
    <>
      <header className="flex shrink-0 flex-col gap-2 px-3.5 py-3">
        <h2 className="text-body-semibold break-words text-text-primary">
          <bdi>{detail.title}</bdi>{" "}
          <span className="text-body-regular text-text-tertiary">#{detail.number}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip variant="caption" color={chip.color} className="gap-1">
            <Icon className="size-3.5" />
            {chip.label}
          </Chip>
          {detail.conflict && (
            <Chip variant="caption" color="rose">
              Merge conflicts
            </Chip>
          )}
          {decision && (
            <Chip variant="caption" color={decision.color}>
              {decision.label}
            </Chip>
          )}
          {detail.labels.map((label) => (
            <Chip key={label} variant="caption" color="soft">
              {label}
            </Chip>
          ))}
        </div>
        <p className="text-caption-1-regular text-text-secondary">
          <bdi>{detail.author}</bdi> · <span dir="ltr" className="font-mono break-all">{detail.head_branch}</span>
          {" into "}
          <span dir="ltr" className="font-mono break-all">{detail.base_branch}</span>
        </p>
        {detail.merged_at ? (
          <p className="text-caption-1-regular text-text-tertiary">
            Merged{detail.merged_by && <> by <bdi>{detail.merged_by}</bdi></>} on {formatTime(detail.merged_at)}
          </p>
        ) : detail.closed_at ? (
          <p className="text-caption-1-regular text-text-tertiary">Closed on {formatTime(detail.closed_at)}</p>
        ) : null}
      </header>

      <Tabs className="min-h-0 flex-1 gap-0">
        <div className="shrink-0 overflow-x-auto">
          <TabList aria-label="Pull request sections" className="min-w-max px-1.5">
            <Tab id="conversation">Conversation</Tab>
            <Tab id="commits" count={detail.commits.items.length + detail.commits.omitted}>
              Commits
            </Tab>
            <Tab id="checks" count={detail.checks.items.length + detail.checks.omitted}>
              Checks
            </Tab>
            <Tab id="files" count={detail.files.items.length + detail.files.omitted}>
              Files changed
            </Tab>
          </TabList>
        </div>

        <TabPanel id="conversation" className="min-h-0 flex-1">
          <ScrollRegion>
            <ConversationItem
              author={detail.author}
              action="opened this pull request"
              time={detail.created_at}
              url={detail.url}
            >
              <div className="mt-2">
                <RichMarkdown
                  content={detail.body}
                  theme={theme}
                  stripLeadingH1={false}
                  emptyMessage="No description provided."
                />
              </div>
            </ConversationItem>
            <Omitted count={detail.conversation.omitted} noun="earlier comments or reviews" url={detail.url} />
            {detail.conversation.items.map((entry) => (
              <ConversationEntry key={entry.url} entry={entry} theme={theme} />
            ))}
          </ScrollRegion>
        </TabPanel>

        <TabPanel id="commits" className="min-h-0 flex-1">
          <ScrollRegion>
            <Omitted count={detail.commits.omitted} noun="earlier commits" url={`${detail.url}/commits`} />
            <ul>
              {detail.commits.items.map((commit) => (
                <li
                  key={commit.sha}
                  className="flex items-start justify-between gap-3 border-b border-separator-border px-3.5 py-2.5 last:border-b-0"
                >
                  <div className="min-w-0">
                    <p className="text-body-2-medium break-words text-text-primary">{commit.headline}</p>
                    <p className="text-caption-1-regular text-text-tertiary">
                      <bdi>{commit.author}</bdi> · {formatTime(commit.committed_at)}
                    </p>
                  </div>
                  <ExternalLink
                    href={commit.url}
                    className="shrink-0 font-mono text-caption-1-regular text-text-secondary"
                  >
                    {commit.short_sha}
                  </ExternalLink>
                </li>
              ))}
            </ul>
          </ScrollRegion>
        </TabPanel>

        <TabPanel id="checks" className="min-h-0 flex-1">
          <ScrollRegion>
            {detail.checks.items.length === 0 ? (
              <Message>No checks have reported on the latest commit.</Message>
            ) : (
              <ul>
                {detail.checks.items.map((check, index) => {
                  const { label, Icon: CheckIcon, tone } = CHECK_VISUAL[check.state];
                  return (
                    <li
                      key={`${check.name}-${index}`}
                      className="flex items-center gap-2 border-b border-separator-border px-3.5 py-2.5 last:border-b-0"
                    >
                      <CheckIcon aria-hidden className={cx("size-4 shrink-0", tone)} />
                      <span className="min-w-0 flex-1 text-body-2-regular break-words text-text-primary">
                        {check.url ? <ExternalLink href={check.url}>{check.name}</ExternalLink> : check.name}
                      </span>
                      <span className="shrink-0 text-caption-1-regular text-text-secondary">{label}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            <Omitted count={detail.checks.omitted} noun="checks" url={`${detail.url}/checks`} />
          </ScrollRegion>
        </TabPanel>

        <TabPanel id="files" className="min-h-0 flex-1">
          <ScrollRegion>
            <p className="flex gap-1.5 px-3.5 py-2 font-mono text-caption-1-medium tabular-nums">
              <span className="text-status-lime-text">+{detail.additions}</span>
              <span className="text-status-rose-text">−{detail.deletions}</span>
            </p>
            {files.map(({ file, defaultOpen }) => (
              <DiffFileSection
                key={file.path}
                file={file}
                previousPath={file.previous_path ?? undefined}
                collapsible
                defaultOpen={defaultOpen}
              />
            ))}
            <Omitted count={detail.files.omitted} noun="files" url={`${detail.url}/files`} />
          </ScrollRegion>
        </TabPanel>
      </Tabs>
    </>
  );
}

export function PullRequestPane({
  workspace,
  pullRequests,
  active,
  theme = "light",
}: {
  workspace: string;
  pullRequests: PullRequestsState;
  active: boolean;
  theme?: "light" | "dark";
}) {
  const { data, error: listError, loading: listLoading, version, refresh } = pullRequests;
  const [selectedKey, setSelectedKey] = useState("");
  const [detail, setDetail] = useState<{ key: string; value: PullRequestDetail } | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const loadedRef = useRef("");

  const items = data?.pull_requests ?? [];
  const selected = items.find((pr) => pullRequestKey(pr) === selectedKey) ?? items[0];
  const key = selected ? pullRequestKey(selected) : "";
  const path = selected ? `${selected.repo}/${selected.number}` : "";

  useEffect(() => {
    const load = `${workspace}:${key}@${version}`;
    if (!active || !key || loadedRef.current === load) return;
    const request = new AbortController();
    setDetailLoading(true);
    setDetailError("");
    void (async () => {
      try {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspace)}/pull-requests/${path}`,
          { signal: request.signal },
        );
        const body = await res.json().catch(() => null);
        if (!res.ok || !body) throw new Error(body?.error || "Could not load the pull request.");
        if (request.signal.aborted) return;
        loadedRef.current = load;
        setDetail({ key, value: body });
      } catch (err) {
        if (request.signal.aborted) return;
        setDetailError(err instanceof Error ? err.message : "Could not load the pull request.");
      } finally {
        if (!request.signal.aborted) setDetailLoading(false);
      }
    })();
    return () => request.abort();
  }, [active, key, path, version, workspace]);

  const shown = detail && detail.key === key ? detail.value : null;
  const busy = listLoading || (Boolean(key) && detailLoading);
  const errors = [listError, ...(data?.errors ?? []), key ? detailError : ""].filter(Boolean);

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
        {items.length > 1 ? (
          <div className="min-w-0 overflow-x-auto">
            <SegmentedControl
              aria-label="Pull request"
              selectedKeys={[key]}
              onSelectionChange={(keys) => {
                const [next] = keys;
                if (next != null) setSelectedKey(String(next));
              }}
            >
              {items.map((pr) => (
                <SegmentedControlItem key={pullRequestKey(pr)} id={pullRequestKey(pr)}>
                  {pullRequestKey(pr)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
        ) : (
          <span className="truncate text-body-2-medium text-text-secondary">
            {selected ? selected.repo : "Pull request"}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1.5">
          {selected && (
            <a
              href={selected.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open on GitHub"
              title="Open on GitHub"
              className="inline-flex size-7 items-center justify-center rounded-lg text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <RiExternalLinkLine aria-hidden className="size-4" />
            </a>
          )}
          <Button
            size="small"
            variant="secondary"
            iconOnly
            leadingIcon={RiRefreshLine}
            aria-label="Refresh pull request"
            title="Refresh pull request"
            disabled={busy}
            onClick={refresh}
          />
        </div>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="shrink-0 px-3.5 py-2.5 text-body-2-regular break-words text-text-error-primary">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}

      {shown ? (
        <PullRequestDetailView key={key} detail={shown} theme={theme} />
      ) : busy ? (
        <div className="flex items-center justify-center gap-2 p-8 text-body-2-regular text-text-tertiary">
          <Spinner size="sm" />
          Loading pull request…
        </div>
      ) : errors.length > 0 || !data ? null : data.branches.length === 0 ? (
        <Message title="No GitHub repository">
          None of this workspace's source folders have a GitHub remote.
        </Message>
      ) : (
        <Message title="No pull request yet">
          {data.branches.map(({ repo, branch }) => (
            <p key={`${repo}:${branch}`} dir="ltr" className="font-mono text-caption-1-regular break-all">
              {repo}: {branch}
            </p>
          ))}
        </Message>
      )}
    </div>
  );
}
