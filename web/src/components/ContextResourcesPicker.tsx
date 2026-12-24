import { useCallback, useEffect, useState } from "react";
import {
  RiAlertLine,
  RiArrowRightSLine,
  RiBookOpenLine,
  RiFileTextLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import type { ContextResourcesResponse } from "../types";
import { Popover } from "@/ds/Popover";
import { StatusMark } from "@/ds/Status";
import { Switch } from "@/ds/Switch";
import { cx } from "@/ds/cx";
import { focusRing, stateMotion } from "@/ds/styles";

export function ContextResourcesPicker({
  workspace,
  onManageResources,
  onOpenEmbeddingSettings,
}: {
  workspace: string;
  onManageResources?: () => void;
  onOpenEmbeddingSettings?: () => void;
}) {
  const storageKey = `engineer.contextResources.enabled.${workspace}`;
  const [data, setData] = useState<ContextResourcesResponse | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [enabled, setEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });

  const load = useCallback(async () => {
    if (!workspace) {
      setData(null);
      return;
    }
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace)}/context-resources`,
      );
      if (res.ok) {
        const json: ContextResourcesResponse = await res.json();
        setData(json);
      }
    } catch {
      // Non-blocking composer indicator.
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggle = (next: boolean) => {
    setEnabled(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      // Ignore storage errors.
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/context-resources/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await load();
    } finally {
      setSyncing(false);
    }
  };

  const synced = data?.counts.synced ?? 0;
  const pending = (data?.counts.unindexed ?? 0) + (data?.counts.stale ?? 0);
  const syncedFiles = (data?.entries ?? []).filter((e) => e.status === "synced").slice(0, 4);

  const embeddingsReady = data?.embedding_ready ?? false;

  const subtitle = data && !embeddingsReady
    ? "Embedding model not configured"
    : data?.last_sync_at
      ? `${synced} synced${pending > 0 ? ` · ${pending} pending` : ""} · ${new Date(data.last_sync_at).toLocaleDateString()}`
      : pending > 0
        ? `${pending} pending · Not synced yet`
        : "Not synced yet";

  const trigger = (
    <AriaButton
      aria-label="Context Resources"
      className={cx(
        "inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded text-caption text-ink-soft data-hovered:text-ink",
        stateMotion,
        focusRing,
      )}
    >
      <RiBookOpenLine className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">Resources ({synced})</span>
      {pending > 0 && <StatusMark state="attention" />}
    </AriaButton>
  );

  return (
    <Popover
      trigger={trigger}
      label="Context Resources"
      placement="top start"
      isOpen={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) void load();
      }}
      className="w-60 p-1.5"
    >
      {/* Compact header */}
      <div className="px-2.5 pt-2 pb-1.5">
        <p className="text-compact text-ink">Context Resources</p>
        <p className="mt-0.5 text-caption font-normal text-ink-soft">{subtitle}</p>
      </div>

      <div className="my-1 h-px bg-line" role="separator" />

      {/* Toggle row — flat menu item, no nested card */}
      <div className="flex items-center justify-between gap-3 rounded-control px-2.5 py-2">
        <span className="text-compact font-normal text-ink">Use in this chat</span>
        <Switch
          isSelected={enabled}
          onChange={handleToggle}
          aria-label="Use Context Resources in this chat"
        />
      </div>

      {/* Preview synced files when present */}
      {syncedFiles.length > 0 && (
        <>
          <div className="my-1 h-px bg-line" role="separator" />
          <div className="flex flex-col py-0.5">
            {syncedFiles.map((file) => (
              <div
                key={file.id}
                className="flex items-center gap-2 rounded-control px-2.5 py-1 text-caption font-normal text-ink-soft"
              >
                <RiFileTextLine
                  className="size-3.5 shrink-0 text-ink-soft"
                  aria-hidden
                />
                <span className="truncate">{file.display_name}</span>
              </div>
            ))}
            {synced > syncedFiles.length && (
              <span className="px-2.5 py-0.5 text-caption font-normal text-ink-soft">
                +{synced - syncedFiles.length} more
              </span>
            )}
          </div>
        </>
      )}

      <div className="my-1 h-px bg-line" role="separator" />

      {/* Menu actions */}
      <div className="flex flex-col">
        {data && !embeddingsReady && onOpenEmbeddingSettings && (
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              onOpenEmbeddingSettings();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-1.5 text-start text-compact font-normal text-ink transition-colors duration-150 hover:bg-ink/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            <RiAlertLine
              className="size-4 shrink-0 text-ink-soft"
              aria-hidden
            />
            <span className="flex-1 truncate">Set up embeddings</span>
          </button>
        )}
        {pending > 0 && embeddingsReady && (
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-1.5 text-start text-compact font-normal text-ink transition-colors duration-150 hover:bg-ink/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50"
          >
            <RiRefreshLine
              className="size-4 shrink-0 text-ink-soft"
              aria-hidden
            />
            <span className="flex-1 truncate">
              {syncing ? "Syncing…" : `Sync pending (${pending})`}
            </span>
          </button>
        )}
        {onManageResources && (
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              onManageResources();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-1.5 text-start text-compact font-normal text-ink transition-colors duration-150 hover:bg-ink/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            <RiBookOpenLine
              className="size-4 shrink-0 text-ink-soft"
              aria-hidden
            />
            <span className="flex-1 truncate">Manage resources</span>
            <RiArrowRightSLine
              className="size-4 shrink-0 text-ink-soft"
              aria-hidden
            />
          </button>
        )}
      </div>
    </Popover>
  );
}
