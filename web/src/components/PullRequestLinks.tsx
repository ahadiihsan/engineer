import type { ComponentType, SyntheticEvent } from "react";
import type { PullRequest, PullRequestSummary } from "../types";
import { cx } from "@/utils/cx";

type IconProps = {
  className?: string;
};

export function PullRequestIcon({ className }: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
    </svg>
  );
}

export function DraftIcon({ className }: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path
        fillRule="evenodd"
        d="M2 2a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm1.25 0a.75.75 0 1 0 1.5 0 .75.75 0 1 0-1.5 0ZM2 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm1.25 0a.75.75 0 1 0 1.5 0 .75.75 0 1 0-1.5 0ZM10 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm1.25 0a.75.75 0 1 0 1.5 0 .75.75 0 1 0-1.5 0ZM3.25 4h1.5v8h-1.5ZM11 2a1 1 0 1 0 2 0 1 1 0 1 0-2 0ZM11 6a1 1 0 1 0 2 0 1 1 0 1 0-2 0ZM11 10a1 1 0 1 0 2 0 1 1 0 1 0-2 0Z"
      />
    </svg>
  );
}

export function MergeIcon({ className }: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z" />
    </svg>
  );
}

export function ConflictIcon({ className }: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
    </svg>
  );
}

export function BranchIcon({ className }: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
    </svg>
  );
}

export function pullRequestVisual(pr: Pick<PullRequestSummary, "state" | "conflict">): {
  Icon: ComponentType<IconProps>;
  tone: string;
} {
  if (pr.state === "merged") {
    return { Icon: MergeIcon, tone: "text-status-purple-text" };
  }
  if (pr.state === "closed") {
    return { Icon: BranchIcon, tone: "text-foreground-icon-tertiary" };
  }
  if (pr.conflict) {
    return { Icon: ConflictIcon, tone: "text-status-rose-text" };
  }
  if (pr.state === "draft") {
    return { Icon: DraftIcon, tone: "text-foreground-icon-secondary" };
  }
  return { Icon: PullRequestIcon, tone: "text-notification-success-foreground" };
}

const CHECK_LABEL: Record<string, string> = {
  success: "checks passing",
  failure: "checks failing",
  pending: "checks running",
};

export function pullRequestStatusLabel(pr: PullRequest): string {
  const parts = [`Pull request #${pr.number}: ${pr.state}`];
  if (pr.conflict) parts.push("merge conflicts");
  if (pr.check_status && CHECK_LABEL[pr.check_status]) parts.push(CHECK_LABEL[pr.check_status]);
  return parts.join(", ");
}

function stop(event: SyntheticEvent) {
  event.stopPropagation();
}

export function PullRequestLinks({
  pullRequests,
}: {
  pullRequests?: PullRequestSummary[] | null;
}) {
  if (!pullRequests || pullRequests.length === 0) {
    return null;
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {pullRequests.map((pr) => {
        const { Icon, tone } = pullRequestVisual(pr);
        return (
          <a
            key={`${pr.repo}#${pr.number}`}
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={pr.title}
            className={cx(
              "inline-flex items-center gap-1 font-mono text-caption-2-medium hover:underline",
              tone,
            )}
            onClick={stop}
            onKeyDown={stop}
          >
            <Icon />
            #{pr.number}
          </a>
        );
      })}
    </span>
  );
}
