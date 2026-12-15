import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MENU_ITEM, MENU_ITEM_ACTIVE } from "@/components/base/dropdown/menu-styles";
import { cx } from "@/utils/cx";
import type {
  MentionFileItem,
  MentionFilesResponse,
  MentionIssuesResponse,
} from "../types";
import { mentionIcon, mentionToken } from "../utils/mentions";

const ISSUE_PREFIX = "gh-";

/** Search text after `@gh-:`, or null when the query targets files. `@gh-` alone lists open issues. */
function issueQuery(query: string): string | null {
  const lower = query.toLowerCase();
  if (lower === ISSUE_PREFIX) return "";
  if (lower.startsWith(`${ISSUE_PREFIX}:`)) return query.slice(ISSUE_PREFIX.length + 1);
  return null;
}

async function fetchFileMentions(
  workspace: string,
  query: string,
  signal: AbortSignal,
): Promise<MentionFileItem[]> {
  const url = `/api/workspaces/${encodeURIComponent(workspace)}/mention-files?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`mention-files ${res.status}`);
  const data = (await res.json()) as MentionFilesResponse;
  return data.files;
}

async function fetchIssueMentions(
  workspace: string,
  query: string,
  signal: AbortSignal,
): Promise<MentionFileItem[]> {
  const url = `/api/workspaces/${encodeURIComponent(workspace)}/mention-issues?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`mention-issues ${res.status}`);
  const data = (await res.json()) as MentionIssuesResponse;
  return data.issues;
}

export interface MentionPopupProps {
  workspace: string;
  /** Query after `@`, or null when the popup should be closed. */
  query: string | null;
  /** Called when the popup should close (selection handled by parent via selection state). */
  onClose: () => void;
  /** Registers keyboard handling with the parent editor container. */
  onSelect: (item: MentionFileItem) => void;
}

export function MentionPopup({ workspace, query, onClose, onSelect }: MentionPopupProps) {
  const [items, setItems] = useState<MentionFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const open = query != null;
  const source = query != null && issueQuery(query) != null ? "issues" : "files";

  const load = useCallback(
    async (q: string) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      try {
        const issues = issueQuery(q);
        const next =
          issues == null
            ? await fetchFileMentions(workspace, q, ctrl.signal)
            : await fetchIssueMentions(workspace, issues, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setItems(next);
        setFailed(false);
        setHighlight(0);
      } catch {
        if (ctrl.signal.aborted) return;
        setFailed(true);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [workspace],
  );

  // A kind switch replaces the list instead of briefly showing the other source.
  useEffect(() => {
    abortRef.current?.abort();
    setItems([]);
    setFailed(false);
    setHighlight(0);
  }, [source]);

  // Debounced fetch; keep previous list visible while fetching.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => void load(query), 150);
    return () => window.clearTimeout(t);
  }, [open, query, load]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setItems([]);
      setFailed(false);
      setLoading(false);
      setHighlight(0);
    }
  }, [open]);

  const selected = useMemo(() => items[highlight] ?? null, [items, highlight]);

  // Keyboard handling via capture on ownerDocument while open — runs before the
  // editor's own Enter-to-send keydown.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setHighlight((h) => (items.length === 0 ? 0 : (h + 1) % items.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setHighlight((h) => (items.length === 0 ? 0 : (h - 1 + items.length) % items.length));
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (selected) {
          e.preventDefault();
          e.stopPropagation();
          onSelect(selected);
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, items.length, selected, onClose, onSelect]);

  // Keep highlighted row visible.
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-mention-idx="${highlight}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, highlight]);

  if (!open) return null;

  const isEmpty = !loading && !failed && items.length === 0;

  return (
    <div
      role="listbox"
      aria-label={source === "issues" ? "GitHub issue mentions" : "File mentions"}
      className={cx(
        "absolute inset-x-0 bottom-full z-110 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-border-button-default bg-background-primary-default p-1.5 shadow-dropdown",
      )}
    >
      <div ref={listRef} className="flex w-full flex-col gap-0.5 outline-none">
        {failed && (
          <div className="px-2.5 py-2 text-body-2-regular text-text-tertiary">
            Couldn&apos;t load {source}.
          </div>
        )}
        {isEmpty && (
          <div className="px-2.5 py-2 text-body-2-regular text-text-tertiary">
            No {source} match.
          </div>
        )}
        {items.map((item, idx) => {
          const Icon = mentionIcon(item);
          const token = mentionToken(item);
          const isIssue = item.kind === "gh-issue";
          const repo = isIssue ? `${item.target}/${item.path.split("#")[0]}` : "";
          const issueNumber = isIssue
            ? item.path.slice(item.path.lastIndexOf("#") + 1)
            : "";
          const basename = item.path ? item.path.split("/").pop() ?? item.path : item.target;
          const dirPart = item.path.includes("/")
            ? item.path.slice(0, item.path.length - basename.length)
            : "";
          return (
            <button
              key={token}
              type="button"
              role="option"
              aria-selected={idx === highlight}
              data-mention-idx={idx}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => setHighlight(idx)}
              className={cx(
                MENU_ITEM,
                "gap-2.5 px-2.5 py-1.5 text-start",
                idx === highlight && MENU_ITEM_ACTIVE,
              )}
            >
              <Icon
                aria-hidden
                className="size-4 shrink-0 text-foreground-icon-tertiary"
              />
              {isIssue ? (
                <span className="min-w-0 flex-1 truncate text-body-2-regular">
                  <span className="text-text-tertiary">#{issueNumber}</span>
                  <span className="text-text-tertiary"> · </span>
                  <span className="text-text-primary">{item.title}</span>
                </span>
              ) : (
                <span className="min-w-0 flex-1 text-body-2-regular">
                  <span className="text-text-tertiary">{item.target}/</span>
                  {dirPart && <span className="text-text-tertiary">{dirPart}</span>}
                  <span className="text-text-primary">{basename}</span>
                </span>
              )}
              <span className="max-w-[10rem] shrink-0 truncate rounded-md bg-background-tertiary-default px-1.5 py-0.5 text-caption-2-medium text-text-tertiary">
                {isIssue ? repo : item.kind === "dir" ? "dir" : "file"}
              </span>
            </button>
          );
        })}
        {loading && items.length === 0 && (
          <div className="px-2.5 py-2 text-body-2-regular text-text-tertiary">Loading…</div>
        )}
      </div>
    </div>
  );
}
