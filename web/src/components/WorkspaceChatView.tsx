import { reduceActivity } from "@/src/utils/chatActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiAddLine,
  RiArchiveLine,
  RiArrowLeftLine,
  RiArrowRightSLine,
  RiChat3Line,
  RiDeleteBinLine,
  RiFileList3Line,
  RiFolder3Line,
  RiFolderOpenLine,
  RiInboxUnarchiveLine,
  RiMenuLine,
  RiMore2Line,
  RiSettings3Line,
  RiSparklingLine,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Popover, PopoverTrigger } from "@/components/base/popover/popover";
import { SearchField } from "@/components/base/search-field/search-field";
import { cx } from "@/utils/cx";
import { usePullRequests } from "../utils/usePullRequests";
import { connectChat, type ChatConnectionState } from "../utils/chatConnection";
import { AgentChatView } from "./AgentChatView";
import { AgentIcon, agentLabel } from "./AgentIcon";
import { DEFAULT_CHAT_RUNNERS } from "./AgentSelector";
import { ProposedBranchSwitchCard, parseProposedBranchSwitch } from "./ProposedBranchSwitchCard";
import { ProposedWorkItemsCard, parseProposedWorkItems } from "./ProposedWorkItemsCard";
import { ContextResourcesPicker } from "./ContextResourcesPicker";
import { pullRequestStatusLabel, pullRequestVisual } from "./PullRequestLinks";
import { WorkspaceBranchPicker } from "./WorkspaceBranchPicker";
import { WorkspaceFilesView, type FilesSubTab } from "./WorkspaceFilesView";
import type { LocalFileCitation } from "./RichMarkdown";
import { WorkspaceRightPanel, type RightPanelTab } from "./WorkspaceRightPanel";
import { WorkspaceSettingsPanel } from "./WorkspaceSettings";
import type {
  ChatApprovalLevel,
  ChatCitation,
  ChatMessage,
  ChatModelOption,
  ChatPromptMode,
  ChatQueuedPrompt,
  PendingApproval,
  SessionRecord,
  WorkItemSummary,
  WorkspaceSummary,
} from "../types";

export interface WorkspaceChatLaunch {
  nonce: number;
  workspace: string;
  runner: string;
  purpose: "general" | "intake";
  model?: string | null;
  thinkingLevel?: string | null;
  initialPrompt?: string;
  attachmentFilenames?: string[];
  title?: string;
}

const WORKSPACE_ITEM_KEY = "__workspace__";

function shortSessionTitle(session: SessionRecord): string {
  if (session.title && session.title.trim()) return session.title.trim();
  if (session.purpose === "intake") return "PRD intake";
  return session.id;
}

function shortTime(createdAt: string): string {
  const parts = createdAt.split(" ");
  if (parts.length === 2) return parts[1].slice(0, 5);
  return createdAt.slice(0, 10);
}

function cleanCitationPath(raw: string): string {
  return raw.split("#")[0].replace(/:\d+(?:-\d+)?(?::\d+)?$/, "");
}

function positiveLineNumber(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const line = Math.trunc(value);
  return line > 0 ? line : undefined;
}

export function WorkspaceChatView({
  isVisible,
  workspaces,
  activeWorkspace,
  defaultRunner,
  existingTags = [],
  pendingLaunch,
  onConsumeLaunch,
  onWorkspacesChanged,
  onWorkItemsCreated,
  onSelectWorkItem,
  onAddWorkspace,
  onOpenEmbeddingSettings,
  theme = "light",
}: {
  isVisible: boolean;
  workspaces: WorkspaceSummary[];
  activeWorkspace: string;
  defaultRunner: string;
  existingTags?: string[];
  pendingLaunch?: WorkspaceChatLaunch | null;
  onConsumeLaunch?: () => void;
  onWorkspacesChanged: () => Promise<void>;
  onWorkItemsCreated?: (items: WorkItemSummary[]) => void;
  onSelectWorkItem?: (itemId: string, workspaceId: string) => void;
  onAddWorkspace?: () => void;
  onOpenEmbeddingSettings?: () => void;
  theme?: "light" | "dark";
}) {
  const [selectedWs, setSelectedWs] = useState<string>(activeWorkspace || workspaces[0]?.id || "");
  const [panelMode, setPanelMode] = useState<
    | { kind: "chat" }
    | { kind: "settings"; wsId: string }
    | { kind: "files"; wsId: string; tab?: FilesSubTab; file?: LocalFileCitation | null }
  >({ kind: "chat" });
  const [sessionsByWs, setSessionsByWs] = useState<Record<string, SessionRecord[]>>({});
  const [loadingWs, setLoadingWs] = useState<Record<string, boolean>>({});
  const [workspaceListOpen, setWorkspaceListOpen] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activePurpose, setActivePurpose] = useState<"general" | "intake">("general");
  const [activeRunner, setActiveRunner] = useState<string>(defaultRunner || "claude");

  const [newChatPicker, setNewChatPicker] = useState<{ open: boolean; purpose: "general" | "intake" }>({ open: false, purpose: "general" });
  const [agentPickTarget, setAgentPickTarget] = useState<{ purpose: "general" | "intake"; wsId: string } | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [menuOpenWs, setMenuOpenWs] = useState<string | null>(null);
  const [showArchivedByWs, setShowArchivedByWs] = useState<Record<string, boolean>>({});
  const [deleteTargetSession, setDeleteTargetSession] = useState<{ wsId: string; session: SessionRecord } | null>(null);
  const [deletingSession, setDeletingSession] = useState(false);
  const [deleteSessionError, setDeleteSessionError] = useState("");
  const [deleteTargetWs, setDeleteTargetWs] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState("");

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [queuedPrompts, setQueuedPrompts] = useState<ChatQueuedPrompt[]>([]);

  const openDiffReviewTab = useCallback(
    (focusFileKey?: string) => {
      if (!selectedWs) return;
      const tabId = `diff:${selectedWs}`;
      setRightTabsByWs((prev) => {
        const existing = prev[selectedWs] ?? [];
        const idx = existing.findIndex((t) => t.id === tabId);
        if (idx >= 0) {
          const next = [...existing];
          next[idx] = { ...next[idx], focusFileKey };
          return { ...prev, [selectedWs]: next };
        }
        return {
          ...prev,
          [selectedWs]: [
            ...existing,
            {
              id: tabId,
              kind: "diff",
              title: "Changes",
              workspace: selectedWs,
              focusFileKey,
            },
          ],
        };
      });
      setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: tabId }));
      setRightPanelOpen(true);
    },
    [selectedWs],
  );
  const [approvalLevel, setApprovalLevel] = useState<ChatApprovalLevel>("ask");
  const [currentModel, setCurrentModel] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<ChatModelOption[]>([]);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [activeTurn, setActiveTurn] = useState(false);
  const [liveThinking, setLiveThinking] = useState("");
  const [liveText, setLiveText] = useState("");
  const [liveCitations, setLiveCitations] = useState<ChatCitation[]>([]);
  const [connectionState, setConnectionState] = useState<ChatConnectionState>("idle");
  const connected = connectionState === "connected";
  const [wsError, setWsError] = useState("");

  const socketRef = useRef<WebSocket | null>(null);
  const chatConnectionRef = useRef<ReturnType<typeof connectChat> | null>(null);
  const consumedNonceRef = useRef<number | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const terminalSeqRef = useRef<number>(1);

  // Right split panel (terminal tabs now; extensible to diff, files, preview later)
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightTabsByWs, setRightTabsByWs] = useState<Record<string, RightPanelTab[]>>({});
  const [activeRightTabByWs, setActiveRightTabByWs] = useState<Record<string, string | null>>({});
  const [rightPanelWidthPct, setRightPanelWidthPct] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("engineer.chatSplitWidthPct"));
      if (Number.isFinite(saved) && saved >= 25 && saved <= 75) return saved;
    } catch {
      // ignore storage errors
    }
    return 45;
  });
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const currentRightTabs = useMemo(
    () => (selectedWs ? (rightTabsByWs[selectedWs] ?? []) : []),
    [rightTabsByWs, selectedWs],
  );
  const currentActiveRightTabId = selectedWs ? (activeRightTabByWs[selectedWs] ?? null) : null;

  // Hydrate existing running terminals when switching workspaces.
  useEffect(() => {
    if (!selectedWs) return;
    let cancelled = false;
    void fetch(`/api/workspaces/${encodeURIComponent(selectedWs)}/terminals`)
      .then((res) => (res.ok ? res.json() : []))
      .then((items: Array<{ id: string; workspace: string; title: string; cwd: string; alive: boolean }>) => {
        if (cancelled || !Array.isArray(items)) return;
        setRightTabsByWs((prev) => {
          const existing = prev[selectedWs] ?? [];
          const existingIds = new Set(existing.map((t) => t.id));
          const merged = [...existing];
          for (const item of items) {
            if (!item.alive || existingIds.has(item.id)) continue;
            merged.push({
              id: item.id,
              kind: "terminal",
              title: item.title || "Terminal",
              workspace: selectedWs,
              cwd: item.cwd,
            });
          }
          if (merged.length === existing.length) return prev;
          return { ...prev, [selectedWs]: merged };
        });
        if (items.length > 0) {
          setActiveRightTabByWs((prev) => {
            if (prev[selectedWs]) return prev;
            return { ...prev, [selectedWs]: items[0].id };
          });
        }
      })
      .catch(() => {
        // ignore transient errors
      });
    return () => {
      cancelled = true;
    };
  }, [selectedWs]);

  const openFilePreviewTab = useCallback(
    (citation: LocalFileCitation) => {
      if (!selectedWs) return;
      const cleanPath = cleanCitationPath(citation.ref);
      const filename = cleanPath.split("/").filter(Boolean).pop() || cleanPath;
      const tabId = `file:${cleanPath}`;
      setRightTabsByWs((prev) => {
        const existing = prev[selectedWs] ?? [];
        const idx = existing.findIndex((t) => t.id === tabId);
        if (idx >= 0) {
          const next = [...existing];
          next[idx] = {
            ...next[idx],
            line: citation.line,
            endLine: citation.endLine,
            title: filename,
          };
          return { ...prev, [selectedWs]: next };
        }
        return {
          ...prev,
          [selectedWs]: [
            ...existing,
            {
              id: tabId,
              kind: "file",
              title: filename,
              workspace: selectedWs,
              fileRef: citation.ref,
              line: citation.line,
              endLine: citation.endLine,
            },
          ],
        };
      });
      setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: tabId }));
      setRightPanelOpen(true);
    },
    [selectedWs],
  );

  const openCitationTab = useCallback(
    (citation: ChatCitation) => {
      if (!selectedWs) return;
      const resourceId = citation.resource_id?.trim() || undefined;
      const cleanPath = citation.path?.trim() ? cleanCitationPath(citation.path.trim()) : "";
      if (!resourceId && !cleanPath) return;
      const filename = cleanPath.split("/").filter(Boolean).pop() || cleanPath;
      const displayTitle = citation.title?.trim();
      const title = resourceId
        ? displayTitle || filename || resourceId
        : filename || displayTitle || cleanPath;
      const tabId = resourceId ? `res:${resourceId}` : `file:${cleanPath}`;
      const line = positiveLineNumber(citation.start_line);
      let endLine = positiveLineNumber(citation.end_line);
      if (line !== undefined && endLine !== undefined && endLine < line) {
        endLine = line;
      }
      setRightTabsByWs((prev) => {
        const existing = prev[selectedWs] ?? [];
        const idx = existing.findIndex((t) => t.id === tabId);
        if (idx >= 0) {
          const next = [...existing];
          next[idx] = {
            ...next[idx],
            title,
            line,
            endLine,
            resourceId,
            ...(cleanPath ? { fileRef: cleanPath } : {}),
          };
          return { ...prev, [selectedWs]: next };
        }
        return {
          ...prev,
          [selectedWs]: [
            ...existing,
            {
              id: tabId,
              kind: "file",
              title,
              workspace: selectedWs,
              fileRef: cleanPath || undefined,
              line,
              endLine,
              resourceId,
            },
          ],
        };
      });
      setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: tabId }));
      setRightPanelOpen(true);
    },
    [selectedWs],
  );

  const openNewTerminalTab = useCallback(
    (wsId?: string) => {
      const targetWs = wsId ?? selectedWs;
      if (!targetWs) return;
      const seq = terminalSeqRef.current++;
      const id = `term-${Date.now()}-${seq}`;
      const terminals = (rightTabsByWs[targetWs] ?? []).filter((tab) => tab.kind === "terminal");
      const tabTitle = terminals.length === 0 ? targetWs : `${targetWs} (${terminals.length + 1})`;
      const newTab: RightPanelTab = {
        id,
        kind: "terminal",
        title: tabTitle,
        workspace: targetWs,
      };
      setRightTabsByWs((prev) => ({
        ...prev,
        [targetWs]: [...(prev[targetWs] ?? []), newTab],
      }));
      setActiveRightTabByWs((prev) => ({
        ...prev,
        [targetWs]: id,
      }));
      setRightPanelOpen(true);
    },
    [rightTabsByWs, selectedWs],
  );

  const closeRightTab = useCallback(
    (tabId: string) => {
      if (!selectedWs) return;
      const tabs = rightTabsByWs[selectedWs] ?? [];
      const closing = tabs.find((t) => t.id === tabId);
      const remaining = tabs.filter((t) => t.id !== tabId);

      setRightTabsByWs((prev) => ({
        ...prev,
        [selectedWs]: remaining,
      }));
      setActiveRightTabByWs((prev) => {
        if (prev[selectedWs] !== tabId) return prev;
        return {
          ...prev,
          [selectedWs]: remaining.length > 0 ? remaining[remaining.length - 1].id : null,
        };
      });

      if (closing?.kind === "terminal") {
        void fetch(
          `/api/workspaces/${encodeURIComponent(selectedWs)}/terminals/${encodeURIComponent(tabId)}`,
          { method: "DELETE" },
        ).catch(() => {});
      }

      if (remaining.length === 0) {
        setRightPanelOpen(false);
      }
    },
    [rightTabsByWs, selectedWs],
  );

  const pullRequestTabActive =
    currentRightTabs.find((tab) => tab.id === currentActiveRightTabId)?.kind === "pull_request";
  const pullRequestPanelOpen = rightPanelOpen && pullRequestTabActive;
  const terminalPanelOpen = rightPanelOpen && !pullRequestTabActive;

  const toggleRightPanel = useCallback(() => {
    if (terminalPanelOpen) {
      setRightPanelOpen(false);
      return;
    }
    const lastOtherTab = currentRightTabs.filter((tab) => tab.kind !== "pull_request").at(-1);
    if (!lastOtherTab) {
      if (selectedWs) openNewTerminalTab(selectedWs);
      return;
    }
    if (pullRequestTabActive) {
      setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: lastOtherTab.id }));
    }
    setRightPanelOpen(true);
  }, [currentRightTabs, openNewTerminalTab, pullRequestTabActive, selectedWs, terminalPanelOpen]);

  const togglePullRequestPanel = useCallback(() => {
    if (pullRequestPanelOpen) {
      setRightPanelOpen(false);
      return;
    }
    if (!selectedWs) return;
    const tabId = `pull-request:${selectedWs}`;
    setRightTabsByWs((prev) => {
      const existing = prev[selectedWs] ?? [];
      if (existing.some((tab) => tab.id === tabId)) return prev;
      const tab: RightPanelTab = {
        id: tabId,
        kind: "pull_request",
        title: "Pull request",
        workspace: selectedWs,
      };
      return { ...prev, [selectedWs]: [...existing, tab] };
    });
    setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: tabId }));
    setRightPanelOpen(true);
  }, [pullRequestPanelOpen, selectedWs]);

  const pullRequests = usePullRequests({
    workspace: selectedWs,
    branch: workspaces.find((w) => w.id === selectedWs)?.targets?.[0]?.current_branch,
    enabled: isVisible,
    activeTurn,
  });
  const currentPullRequests = pullRequests.data?.pull_requests ?? [];
  const pullRequestLabel = currentPullRequests.map(pullRequestStatusLabel).join("; ");

  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: MouseEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((rect.right - e.clientX) / rect.width) * 100;
      const clamped = Math.min(75, Math.max(25, rawPct));
      setRightPanelWidthPct(clamped);
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      try {
        window.localStorage.setItem("engineer.chatSplitWidthPct", String(Math.round(rightPanelWidthPct)));
      } catch {
        // ignore storage errors
      }
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDraggingSplit, rightPanelWidthPct]);

  useEffect(() => {
    if (!selectedWs && (activeWorkspace || workspaces[0]?.id)) {
      setSelectedWs(activeWorkspace || workspaces[0].id);
    }
  }, [activeWorkspace, workspaces, selectedWs]);

  const sessionRequests = useRef(new Map<string, AbortController>());
  const fetchSessions = useCallback(async (wsId: string, background = false, signal?: AbortSignal) => {
    if (!wsId) return;
    const previous = sessionRequests.current.get(wsId);
    if (background && previous) return;
    previous?.abort();
    const request = new AbortController();
    sessionRequests.current.set(wsId, request);
    if (!background) setLoadingWs((prev) => ({ ...prev, [wsId]: true }));
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/sessions`, {
        signal: signal ? AbortSignal.any([signal, request.signal]) : request.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as SessionRecord[];
      if (request.signal.aborted || signal?.aborted) return;
      setSessionsByWs((prev) => ({ ...prev, [wsId]: data }));
      return data;
    } catch {
      // ignore transient network errors
    } finally {
      if (sessionRequests.current.get(wsId) === request) {
        sessionRequests.current.delete(wsId);
        if (!background) setLoadingWs((prev) => ({ ...prev, [wsId]: false }));
      }
    }
  }, []);

  useEffect(() => {
    for (const ws of workspaces) {
      void fetchSessions(ws.id);
    }
  }, [workspaces, fetchSessions]);

  useEffect(() => {
    if (!isVisible) return;
    const refresh = () => {
      if (document.hidden) return;
      for (const ws of workspaces) void fetchSessions(ws.id, true);
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [isVisible, workspaces, fetchSessions]);

  const chatSelection = useRef(0);
  const closeSocket = useCallback(() => {
    chatSelection.current += 1;
    chatConnectionRef.current?.close();
    chatConnectionRef.current = null;
    setConnectionState("idle");
    setActiveTurn(false);
    setQueuedPrompts([]);
  }, []);

  useEffect(() => closeSocket, [closeSocket]);

  const selectWorkspace = (wsId: string) => {
    if (wsId === selectedWs) return;
    closeSocket();
    setActiveSessionId(null);
    setMessages([]);
    setQueuedPrompts([]);
    setSelectedWs(wsId);
  };

  const connectWorkspaceSocket = useCallback(
    (opts: {
      wsId: string;
      runner: string;
      purpose: "general" | "intake";
      resumeSession?: string | null;
      model?: string | null;
      thinkingLevel?: string | null;
      title?: string;
      initialPayload?: { text: string; attachments: string[] };
    }) => {
      closeSocket();
      setWorkspaceListOpen(false);
      setWsError("");
      setPanelMode({ kind: "chat" });
      setSelectedWs(opts.wsId);
      setActiveSessionId(opts.resumeSession ?? null);
      setActiveRunner(opts.runner);
      setActivePurpose(opts.purpose);

      let pendingPayload = opts.initialPayload;
      let sessionId = opts.resumeSession ?? null;
      const params = new URLSearchParams({
        scope: "workspace",
        workspace: opts.wsId,
        runner: opts.runner,
        purpose: opts.purpose,
      });
      if (opts.resumeSession) params.set("resume_session", opts.resumeSession);
      if (opts.model) params.set("model", opts.model);
      if (opts.thinkingLevel) params.set("thinking_level", opts.thinkingLevel);
      if (opts.title) params.set("title", opts.title);

      const handleMessage = (msg: Record<string, unknown>, ws: WebSocket) => {
        try {
          switch (msg.type) {
            case "snapshot": {
              if (typeof msg.session_id === "string") {
                sessionId = msg.session_id;
                setActiveSessionId(sessionId);
              }
              setWsError("");
              if (typeof msg.runner === "string") setActiveRunner(msg.runner);
              setApprovalLevel((msg.approval_level as ChatApprovalLevel) ?? "ask");
              setCurrentModel(typeof msg.current_model === "string" ? msg.current_model : null);
              setThinkingLevel(typeof msg.current_thinking_level === "string" ? msg.current_thinking_level : null);
              setAvailableModels(Array.isArray(msg.available_models) ? (msg.available_models as ChatModelOption[]) : []);
              setMessages(Array.isArray(msg.messages) ? (msg.messages as ChatMessage[]) : []);
              setPendingApprovals(Array.isArray(msg.pending_approvals) ? (msg.pending_approvals as PendingApproval[]) : []);
              setQueuedPrompts(Array.isArray(msg.queued_prompts) ? (msg.queued_prompts as ChatQueuedPrompt[]) : []);
              setActiveTurn(Boolean(msg.active_turn));
              setLiveThinking(typeof msg.live_thinking === "string" ? msg.live_thinking : "");
              setLiveText(typeof msg.live_text === "string" ? msg.live_text : "");
              setLiveCitations(Array.isArray(msg.live_citations) ? (msg.live_citations as ChatCitation[]) : []);
              void fetchSessions(opts.wsId);

              if (pendingPayload && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: "send_message",
                  text: pendingPayload.text,
                  attachments: pendingPayload.attachments,
                }));
                pendingPayload = undefined;
              }
              break;
            }
            case "models_updated":
              setCurrentModel(typeof msg.current_model === "string" ? msg.current_model : null);
              setAvailableModels(Array.isArray(msg.available_models) ? (msg.available_models as ChatModelOption[]) : []);
              break;
            case "queue_updated":
              setQueuedPrompts(Array.isArray(msg.queued_prompts) ? (msg.queued_prompts as ChatQueuedPrompt[]) : []);
              break;
            case "title_updated": {
              const title =
                typeof msg.title === "string" && msg.title.trim() ? msg.title.trim() : null;
              if (title) {
                const sid =
                  typeof msg.session_id === "string" ? msg.session_id : sessionId;
                if (sid) {
                  setSessionsByWs((prev) => ({
                    ...prev,
                    [opts.wsId]: (prev[opts.wsId] ?? []).map((s) =>
                      s.id === sid ? { ...s, title } : s,
                    ),
                  }));
                }
              }
              break;
            }
            case "runner_switched": {
              if (typeof msg.runner === "string") setActiveRunner(msg.runner);
              const dividerMsg = msg.message as ChatMessage | undefined;
              if (dividerMsg) setMessages((prev) => [...prev, dividerMsg]);
              setPendingApprovals([]);
              setActiveTurn(false);
              setLiveThinking("");
              setLiveText("");
              setLiveCitations([]);
              void fetchSessions(opts.wsId);
              break;
            }
            case "user_message": {
              const userMsg = msg.message as ChatMessage | undefined;
              if (userMsg) setMessages((prev) => [...prev, userMsg]);
              setLiveThinking("");
              setLiveText("");
              setLiveCitations([]);
              break;
            }
            case "assistant_delta": {
              const delta = typeof msg.delta === "string" ? msg.delta : "";
              if (msg.kind === "reasoning") {
                setLiveThinking((prev) => prev + delta);
              } else {
                setLiveText((prev) => prev + delta);
              }
              break;
            }
            case "citations_updated": {
              setLiveCitations(Array.isArray(msg.citations) ? (msg.citations as ChatCitation[]) : []);
              break;
            }
            case "assistant_message": {
              const assistantMsg = msg.message as ChatMessage | undefined;
              if (assistantMsg) setMessages((prev) => [...prev, assistantMsg]);
              setLiveThinking("");
              setLiveText("");
              setLiveCitations((prev) => prev.filter((citation) => citation.citation_marker));
              break;
            }
            case "tool_call":
            case "tool_result":
            case "activity_updated":
              setMessages((prev) => reduceActivity(prev, msg));
              break;
            case "approval_request": {
              const req = msg.approval as PendingApproval | undefined;
              if (req) setPendingApprovals((prev) => [...prev, req]);
              break;
            }
            case "approval_resolved": {
              const reqId = typeof msg.request_id === "string" ? msg.request_id : "";
              setPendingApprovals((prev) => prev.filter((a) => a.request_id !== reqId));
              break;
            }
            case "turn_state": {
              const running = Boolean(msg.active_turn);
              setActiveTurn(running);
              if (!running) {
                setLiveThinking("");
                setLiveText("");
                setLiveCitations([]);
              }
              break;
            }
            case "error": {
              const message = typeof msg.message === "string" ? msg.message : "Chat session error.";
              setWsError(message);
              setMessages((prev) => [
                ...prev,
                {
                  id: `err-${Date.now()}`,
                  role: "system",
                  blocks: [{ type: "text", text: message }],
                  created_at: "",
                },
              ]);
              setActiveTurn(false);
              break;
            }
            default:
              break;
          }
        } catch {
          // Ignore an invalid chat event.
        }
      };

      chatConnectionRef.current = connectChat({
        params,
        socketRef,
        onMessage: handleMessage,
        onStateChange: (state) => {
          setConnectionState(state);
          if (state === "connecting" || state === "connected") return;
          setActiveTurn(false);
          setPendingApprovals([]);
          setQueuedPrompts([]);
          setLiveThinking("");
          setLiveText("");
          setLiveCitations([]);
        },
        isSessionClosed: async (id, signal) => {
          const sessions = await fetchSessions(opts.wsId, false, signal);
          return sessions?.some((session) => session.id === id && session.status === "closed") ?? false;
        },
        onSessionClosed: async (id, signal) => {
          const res = await fetch(
            `/api/workspaces/${encodeURIComponent(opts.wsId)}/sessions/${encodeURIComponent(id)}/chat`,
            { signal },
          );
          if (!res.ok) return;
          const data = (await res.json()) as { messages?: ChatMessage[] };
          if (!signal.aborted) setMessages(data.messages ?? []);
        },
      });
    },
    [closeSocket, fetchSessions],
  );

  const openExistingSession = useCallback(
    async (wsId: string, session: SessionRecord) => {
      closeSocket();
      setWorkspaceListOpen(false);
      const selection = chatSelection.current;
      setMessages([]);
      setPendingApprovals([]);
      setQueuedPrompts([]);
      setLiveThinking("");
      setLiveText("");
      setLiveCitations([]);
      setPanelMode({ kind: "chat" });
      setSelectedWs(wsId);
      setActiveSessionId(session.id);
      setActiveRunner(session.runner);
      setActivePurpose(session.purpose === "intake" ? "intake" : "general");
      setWsError("");

      try {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(wsId)}/sessions/${encodeURIComponent(session.id)}/chat`,
        );
        if (res.ok) {
          const data = (await res.json()) as { messages?: ChatMessage[] };
          if (chatSelection.current === selection) {
            setMessages(Array.isArray(data.messages) ? data.messages : []);
          }
        }
      } catch {
        if (chatSelection.current === selection) setWsError("Could not load chat history.");
      }

      if (chatSelection.current !== selection || session.archived) return;
      connectWorkspaceSocket({
        wsId,
        runner: session.runner,
        purpose: session.purpose === "intake" ? "intake" : "general",
        resumeSession: session.id,
      });
    },
    [closeSocket, connectWorkspaceSocket],
  );

  useEffect(() => {
    if (!pendingLaunch) return;
    if (consumedNonceRef.current === pendingLaunch.nonce) return;
    consumedNonceRef.current = pendingLaunch.nonce;

    const text = pendingLaunch.initialPrompt?.trim() ?? "";
    const title =
      pendingLaunch.title ||
      (text ? text.slice(0, 48) : pendingLaunch.purpose === "intake" ? "PRD intake" : "New chat");

    const attachments = pendingLaunch.attachmentFilenames ?? [];
    const initialPayload = text || attachments.length > 0 ? { text, attachments } : undefined;

    setMessages([]);
    setPendingApprovals([]);
    setQueuedPrompts([]);
    setActiveSessionId(null);
    connectWorkspaceSocket({
      wsId: pendingLaunch.workspace,
      runner: pendingLaunch.runner,
      purpose: pendingLaunch.purpose,
      model: pendingLaunch.model,
      thinkingLevel: pendingLaunch.thinkingLevel,
      title,
      initialPayload,
    });
    onConsumeLaunch?.();
  }, [pendingLaunch, connectWorkspaceSocket, onConsumeLaunch]);

  const sendMessage = useCallback(
    (text: string, attachmentFilenames: string[], mode?: ChatPromptMode) => {
      const ws = socketRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return false;

      if (activeSessionId && text.trim()) {
        const current = (sessionsByWs[selectedWs] ?? []).find((s) => s.id === activeSessionId);
        if (current && !current.title) {
          const derived = text.trim().slice(0, 48);
          void fetch(
            `/api/workspaces/${encodeURIComponent(selectedWs)}/sessions/${encodeURIComponent(activeSessionId)}/title`,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: derived }),
            },
          ).then(() => fetchSessions(selectedWs));
        }
      }

      ws.send(
        JSON.stringify({
          type: "send_message",
          text,
          attachments: attachmentFilenames,
          mode,
        }),
      );
      return true;
    },
    [selectedWs, activeSessionId, sessionsByWs, fetchSessions],
  );

  const startFreshChat = (purpose: "general" | "intake", wsId: string) => {
    if (!wsId) return;
    setNewChatPicker({ open: false, purpose: "general" });
    setPickerQuery("");
    setAgentPickTarget({ purpose, wsId });
  };

  const launchFreshChatWithRunner = (purpose: "general" | "intake", wsId: string, runner: string) => {
    if (!wsId) return;
    setAgentPickTarget(null);
    setMessages([]);
    setPendingApprovals([]);
    setQueuedPrompts([]);
    setActiveSessionId(null);
    connectWorkspaceSocket({
      wsId,
      runner,
      purpose,
      model: null,
      thinkingLevel: null,
      title: purpose === "intake" ? "PRD intake" : undefined,
    });
  };

  const handleOpenNewChat = (purpose: "general" | "intake") => {
    if (workspaces.length === 0) return;
    if (workspaces.length === 1) {
      startFreshChat(purpose, workspaces[0].id);
      return;
    }
    setPickerQuery("");
    setNewChatPicker({ open: true, purpose });
  };

  const toggleSessionArchived = async (wsId: string, sess: SessionRecord, nextArchived: boolean) => {
    setActionError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(wsId)}/sessions/${encodeURIComponent(sess.id)}/archive`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ archived: nextArchived }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not update session archive state.");
      }
      if (selectedWs === wsId && activeSessionId === sess.id) {
        closeSocket();
        setActiveSessionId(null);
        setMessages([]);
      }
      await fetchSessions(wsId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not archive session.");
    }
  };

  const confirmDeleteSession = async () => {
    if (!deleteTargetSession || deletingSession) return;
    const { wsId, session } = deleteTargetSession;
    setDeletingSession(true);
    setDeleteSessionError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(wsId)}/sessions/${encodeURIComponent(session.id)}`,
        { method: "DELETE" },
      );
      if (!res.ok && res.status !== 404) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not delete session.");
      }
      if (selectedWs === wsId && activeSessionId === session.id) {
        closeSocket();
        setActiveSessionId(null);
        setMessages([]);
      }
      setSessionsByWs((prev) => ({
        ...prev,
        [wsId]: (prev[wsId] ?? []).filter((item) => item.id !== session.id),
      }));
      setDeleteTargetSession(null);
      await fetchSessions(wsId);
    } catch (err) {
      setDeleteSessionError(err instanceof Error ? err.message : "Could not delete session.");
    } finally {
      setDeletingSession(false);
    }
  };

  const openFolderInManager = async (wsId: string) => {
    setMenuOpenWs(null);
    setActionError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/open-folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setActionError(body?.error || `Could not open folder for ${wsId}.`);
      }
    } catch {
      setActionError(`Could not open folder for ${wsId}.`);
    }
  };

  const confirmDeleteWorkspace = async () => {
    if (!deleteTargetWs || deleting) return;
    setDeleting(true);
    setActionError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(deleteTargetWs)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || `Could not remove ${deleteTargetWs}.`);
      }
      if (selectedWs === deleteTargetWs) {
        closeSocket();
        setActiveSessionId(null);
        setMessages([]);
        setSelectedWs("");
      }
      if (panelMode.kind !== "chat" && panelMode.wsId === deleteTargetWs) {
        setPanelMode({ kind: "chat" });
      }
      setDeleteTargetWs(null);
      await onWorkspacesChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove workspace.");
    } finally {
      setDeleting(false);
    }
  };

  const activeSession = useMemo(
    () => (sessionsByWs[selectedWs] ?? []).find((s) => s.id === activeSessionId) ?? null,
    [sessionsByWs, selectedWs, activeSessionId],
  );

  const settingsTarget = panelMode.kind === "settings"
    ? workspaces.find((w) => w.id === panelMode.wsId) ?? null
    : null;

  const filteredPickerWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.id.toLowerCase().includes(pickerQuery.trim().toLowerCase())),
    [workspaces, pickerQuery],
  );

  const workspaceListToggle = (
    <Button
      variant="ghost"
      size="small"
      iconOnly
      leadingIcon={RiMenuLine}
      className="shrink-0"
      aria-expanded={workspaceListOpen}
      aria-controls="workspace-chat-list"
      aria-label={workspaceListOpen ? "Hide workspace list" : "Show workspace list"}
      title={workspaceListOpen ? "Hide workspace list" : "Show workspace list"}
      onClick={() => setWorkspaceListOpen((open) => !open)}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden @min-[42rem]/shell:flex-row">
      {(workspaceListOpen || panelMode.kind !== "chat") && (
        <div className="shrink-0 border-b border-separator-border bg-background-primary-default px-3 py-2 @min-[42rem]/shell:hidden">
          {workspaceListToggle}
        </div>
      )}
      <aside
        id="workspace-chat-list"
        aria-label="Workspace chats"
        className={cx(
          "min-h-0 min-w-0 flex-1 flex-col bg-background-primary-default @min-[42rem]/shell:flex @min-[42rem]/shell:w-64 @min-[42rem]/shell:flex-none @min-[42rem]/shell:border-e @min-[42rem]/shell:border-separator-border",
          workspaceListOpen ? "flex" : "hidden",
        )}
      >
        <div className="flex flex-col gap-1.5 border-b border-separator-border p-3">
          <PopoverTrigger
            isOpen={newChatPicker.open}
            onOpenChange={(open) => {
              setNewChatPicker((prev) => ({ ...prev, open }));
              if (!open) setPickerQuery("");
            }}
          >
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiAddLine}
              className="w-full justify-start"
              disabled={workspaces.length === 0}
              onClick={() => handleOpenNewChat("general")}
            >
              New chat
            </Button>
            <Popover placement="bottom start" className="w-60 p-1.5">
              <div className="flex flex-col gap-1.5">
                <span className="px-1.5 pt-0.5 text-caption-1-semibold text-text-secondary">
                  {newChatPicker.purpose === "intake" ? "PRD intake workspace" : "New chat workspace"}
                </span>
                <SearchField
                  size="small"
                  shape="rounded"
                  aria-label="Filter workspaces"
                  placeholder="Filter workspaces…"
                  value={pickerQuery}
                  onChange={setPickerQuery}
                />
                <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                  {filteredPickerWorkspaces.map((ws) => (
                    <li key={ws.id}>
                      <button
                        type="button"
                        onClick={() => startFreshChat(newChatPicker.purpose, ws.id)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start text-body-2-medium text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                      >
                        <RiFolder3Line aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                        <span className="truncate">{ws.id}</span>
                      </button>
                    </li>
                  ))}
                  {filteredPickerWorkspaces.length === 0 && (
                    <li className="px-2 py-2 text-caption-1-regular text-text-tertiary">No matching workspaces</li>
                  )}
                </ul>
              </div>
            </Popover>
          </PopoverTrigger>

          <Button
            variant="ghost"
            size="small"
            leadingIcon={RiSparklingLine}
            className="w-full justify-start text-text-secondary hover:text-text-primary"
            disabled={workspaces.length === 0}
            onClick={() => handleOpenNewChat("intake")}
          >
            New PRD intake
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2.5">
          {actionError && (
            <p role="alert" className="rounded-lg bg-status-rose-background px-2.5 py-1.5 text-caption-2-regular text-status-rose-text">
              {actionError}
            </p>
          )}
          {workspaces.length === 0 ? (
            <p className="px-2 py-4 text-caption-1-regular text-text-tertiary">
              No workspaces configured yet.
            </p>
          ) : (
            workspaces.map((ws) => {
              const sessions = sessionsByWs[ws.id] ?? [];
              const isSelectedWs = ws.id === selectedWs && panelMode.kind === "chat";
              const isMenuOpen = menuOpenWs === ws.id;

              return (
                <div key={ws.id} className="flex flex-col gap-0.5">
                  <div
                    className={cx(
                      "group flex items-center gap-0.5 rounded-lg px-2 py-1.5 transition-colors duration-150",
                      isSelectedWs
                        ? "text-text-primary"
                        : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setWorkspaceListOpen(false);
                        selectWorkspace(ws.id);
                        setPanelMode({ kind: "chat" });
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    >
                      <RiFolder3Line aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                      <span className="truncate text-body-2-medium">{ws.id}</span>
                    </button>

                    <div
                      className={cx(
                        "flex shrink-0 items-center gap-0.5 transition-opacity duration-150",
                        isMenuOpen ? "opacity-100" : "@min-[42rem]/shell:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                      )}
                    >
                      <PopoverTrigger
                        isOpen={isMenuOpen}
                        onOpenChange={(open) => setMenuOpenWs(open ? ws.id : null)}
                      >
                        <button
                          type="button"
                          aria-label={`Actions for ${ws.id}`}
                          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-primary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <RiMore2Line aria-hidden className="size-3.5" />
                        </button>
                        <Popover placement="bottom start" className="w-52 p-1.5">
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setMenuOpenWs(null);
                                selectWorkspace(ws.id);
                                setWorkspaceListOpen(false);
                                setPanelMode({ kind: "settings", wsId: ws.id });
                              }}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body-2-regular text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              <RiSettings3Line aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                              <span>Settings</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMenuOpenWs(null);
                                selectWorkspace(ws.id);
                                setWorkspaceListOpen(false);
                                setPanelMode({ kind: "files", wsId: ws.id });
                              }}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body-2-regular text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              <RiFileList3Line aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                              <span>Manage files</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void openFolderInManager(ws.id)}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body-2-regular text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              <RiFolderOpenLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                              <span>Open in file manager</span>
                            </button>
                            <div className="my-1 border-t border-separator-border" />
                            <button
                              type="button"
                              onClick={() => {
                                setMenuOpenWs(null);
                                setDeleteTargetWs(ws.id);
                              }}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body-2-regular text-text-error-primary outline-none transition-colors duration-150 hover:bg-status-rose-background focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              <RiDeleteBinLine aria-hidden className="size-4 shrink-0" />
                              <span>Delete from Engineer</span>
                            </button>
                          </div>
                        </Popover>
                      </PopoverTrigger>

                      <button
                        type="button"
                        aria-label={`New chat in ${ws.id}`}
                        title={`New chat in ${ws.id}`}
                        onClick={() => startFreshChat("general", ws.id)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-primary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                      >
                        <RiAddLine aria-hidden className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5 ps-4">
                    {(() => {
                      const activeSessions = sessions.filter((s) => !s.archived);
                      const archivedSessions = sessions.filter((s) => s.archived);
                      const showArchived = Boolean(showArchivedByWs[ws.id]);

                      const renderSessionRow = (sess: SessionRecord) => {
                        const active = panelMode.kind === "chat" && selectedWs === ws.id && activeSessionId === sess.id;
                        const isArchived = Boolean(sess.archived);
                        const isWorking = !isArchived && (active && connected ? activeTurn : sess.active_turn);
                        return (
                          <div
                            key={sess.id}
                            className={cx(
                              "group/sess flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 transition-colors duration-150",
                              active
                                ? "bg-background-secondary-default text-text-primary shadow-2xs"
                                : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => void openExistingSession(ws.id, sess)}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              {sess.status === "running" ? (
                                <StatusDot color="green" halo={false} />
                              ) : (
                                <RiChat3Line aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                              )}
                              <span className={cx("min-w-0 flex-1 truncate text-caption-1-medium", isArchived && "text-text-tertiary")}>
                                {shortSessionTitle(sess)}
                              </span>
                            </button>
                            {isWorking ? (
                              <AgentThinking
                                variant="spin"
                                label={`${shortSessionTitle(sess)} is working`}
                                hideLabel
                                showTimer={false}
                                className="shrink-0"
                              />
                            ) : (
                              <span className="shrink-0 text-caption-2-regular text-text-tertiary group-hover/sess:hidden group-focus-within/sess:hidden">
                                {shortTime(sess.created_at)}
                              </span>
                            )}
                            <button
                              type="button"
                              aria-label={isArchived ? `Unarchive ${shortSessionTitle(sess)}` : `Archive ${shortSessionTitle(sess)}`}
                              title={isArchived ? "Unarchive session" : "Archive session"}
                              onClick={() => void toggleSessionArchived(ws.id, sess, !isArchived)}
                              className="hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-primary-hover hover:text-text-primary focus-visible:inline-flex focus-visible:ring-2 focus-visible:ring-border-focus-ring group-hover/sess:inline-flex group-focus-within/sess:inline-flex"
                            >
                              {isArchived ? (
                                <RiInboxUnarchiveLine aria-hidden className="size-3.5" />
                              ) : (
                                <RiArchiveLine aria-hidden className="size-3.5" />
                              )}
                            </button>
                            {isArchived && sess.status === "closed" && (
                              <Button
                                size="xs"
                                variant="ghost"
                                iconOnly
                                leadingIcon={RiDeleteBinLine}
                                aria-label={`Delete ${shortSessionTitle(sess)}`}
                                title="Delete session"
                                className="size-5 rounded-md bg-transparent text-foreground-icon-tertiary hover:bg-background-primary-hover hover:text-text-primary active:bg-background-primary-active focus-visible:ring-foreground-icon-secondary focus-visible:ring-offset-0"
                                onClick={() => {
                                  setDeleteSessionError("");
                                  setDeleteTargetSession({ wsId: ws.id, session: sess });
                                }}
                              />
                            )}
                          </div>
                        );
                      };

                      if (loadingWs[ws.id] && sessions.length === 0) {
                        return <span className="px-2 py-1 text-caption-2-regular text-text-tertiary">Loading…</span>;
                      }

                      if (activeSessions.length === 0 && archivedSessions.length === 0) {
                        return (
                          <button
                            type="button"
                            onClick={() => startFreshChat("general", ws.id)}
                            className="rounded-md px-2 py-1 text-start text-caption-2-regular text-text-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                          >
                            Start a chat…
                          </button>
                        );
                      }

                      return (
                        <>
                          {activeSessions.map(renderSessionRow)}
                          {archivedSessions.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setShowArchivedByWs((prev) => ({ ...prev, [ws.id]: !prev[ws.id] }))
                              }
                              className="mt-0.5 flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-start text-caption-2-medium text-text-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              <RiArchiveLine aria-hidden className="size-3 shrink-0" />
                              <span>
                                {showArchived ? "Hide archived" : `Archived (${archivedSessions.length})`}
                              </span>
                            </button>
                          )}
                          {showArchived && archivedSessions.map(renderSessionRow)}
                        </>
                      );
                    })()}
                  </div>
                </div>
              );
            })
          )}
        </div>
        {onAddWorkspace && (
          <div className="border-t border-separator-border p-2.5">
            <Button
              variant="ghost"
              size="small"
              leadingIcon={RiAddLine}
              className="w-full justify-start text-text-secondary hover:text-text-primary"
              onClick={onAddWorkspace}
            >
              Add workspace
            </Button>
          </div>
        )}
      </aside>

      <section
        className={cx(
          "min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background-primary-default @min-[42rem]/shell:flex",
          workspaceListOpen ? "hidden" : "flex",
        )}
      >
        {panelMode.kind === "settings" && settingsTarget ? (
          <>
            <div className="flex shrink-0 items-center gap-2 border-b border-separator-border px-4 py-2.5">
              <Button
                variant="ghost"
                size="small"
                leadingIcon={RiArrowLeftLine}
                onClick={() => setPanelMode({ kind: "chat" })}
              >
                Back to chat
              </Button>
              <RiArrowRightSLine aria-hidden className="size-4 text-foreground-icon-tertiary" />
              <span className="text-body-2-medium text-text-primary">{settingsTarget.id} settings</span>
            </div>
            <WorkspaceSettingsPanel
              workspace={settingsTarget}
              onChanged={onWorkspacesChanged}
              onManageFiles={(wsId) => setPanelMode({ kind: "files", wsId })}
              onClose={() => setPanelMode({ kind: "chat" })}
            />
          </>
        ) : panelMode.kind === "files" ? (
          <WorkspaceFilesView
            workspaces={workspaces}
            initialWorkspace={panelMode.wsId}
            initialTab={panelMode.tab}
            initialDirectoryFile={panelMode.file}
            onBack={() => setPanelMode({ kind: "chat" })}
            onOpenEmbeddingSettings={onOpenEmbeddingSettings}
            onSelectWorkItem={(itemId, wsId) => {
              setPanelMode({ kind: "chat" });
              onSelectWorkItem?.(itemId, wsId);
            }}
          />
        ) : (
          <div ref={splitContainerRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex h-[45px] shrink-0 items-center justify-between gap-2 border-b border-separator-border px-4">
                <div className="flex min-w-0 items-center gap-1.5 text-body-2-medium">
                  {!workspaceListOpen && (
                    <div className="shrink-0 @min-[42rem]/shell:hidden">
                      {workspaceListToggle}
                    </div>
                  )}
                  <RiFolder3Line aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                  <span className="truncate text-text-secondary">{selectedWs || "Workspace"}</span>
                  {activeSession && (
                    <>
                      <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                      <span className="truncate text-text-primary">{shortSessionTitle(activeSession)}</span>
                    </>
                  )}
                  {activePurpose === "intake" && (
                    <Chip variant="caption" color="blue" className="ms-1 shrink-0">
                      PRD intake
                    </Chip>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {wsError && (
                    <span role="alert" className="truncate text-caption-1-regular text-text-error-primary">
                      {wsError}
                    </span>
                  )}
                  {currentPullRequests.length > 0 && (
                    <button
                      type="button"
                      aria-label={pullRequestPanelOpen ? "Hide pull request panel" : pullRequestLabel}
                      aria-pressed={pullRequestPanelOpen}
                      title={pullRequestLabel}
                      onClick={togglePullRequestPanel}
                      className={cx(
                        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-1.5 font-mono text-caption-2-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                        pullRequestPanelOpen
                          ? "bg-background-secondary-default"
                          : "hover:bg-background-secondary-hover",
                      )}
                    >
                      {currentPullRequests.map((pr) => {
                        const { Icon, tone } = pullRequestVisual(pr);
                        return (
                          <span key={`${pr.repo}#${pr.number}`} className={cx("inline-flex items-center gap-1", tone)}>
                            <Icon />#{pr.number}
                          </span>
                        );
                      })}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={terminalPanelOpen ? "Hide terminal panel" : "Open terminal panel"}
                    aria-pressed={terminalPanelOpen}
                    title={terminalPanelOpen ? "Hide terminal panel" : "Open terminal"}
                    disabled={!selectedWs}
                    onClick={toggleRightPanel}
                    className={cx(
                      "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:opacity-40",
                      terminalPanelOpen
                        ? "bg-background-secondary-default text-text-primary"
                        : "text-foreground-icon-tertiary hover:bg-background-secondary-hover hover:text-text-primary",
                    )}
                  >
                    <RiTerminalBoxLine aria-hidden className="size-4" />
                  </button>
                </div>
              </div>

            {connectionState === "reconnecting" && (
              <div role="status" className="shrink-0 border-b border-separator-border px-4 py-2 text-caption-1-regular text-text-secondary">
                Reconnecting to agent…
              </div>
            )}
            {(connectionState === "disconnected" || connectionState === "closed") && (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator-border px-4 py-2 text-caption-1-regular text-text-secondary">
                <span role="status">{connectionState === "closed" ? "Agent session ended." : "Agent disconnected."}</span>
                {connectionState === "closed" ? (
                  activeSession && !activeSession.archived && (
                    <Button variant="secondary" size="small" onClick={() => connectWorkspaceSocket({
                      wsId: selectedWs,
                      runner: activeSession.runner,
                      purpose: activeSession.purpose === "intake" ? "intake" : "general",
                      resumeSession: activeSession.id,
                    })}>
                      Resume Session
                    </Button>
                  )
                ) : (
                  <Button variant="secondary" size="small" onClick={() => chatConnectionRef.current?.retry()}>
                    Reconnect
                  </Button>
                )}
              </div>
            )}

            {activePurpose === "intake" && (activeSessionId || connected) && (
              <div className="flex shrink-0 items-center gap-2 border-b border-separator-border bg-background-secondary-default px-4 py-2 text-caption-1-regular text-text-secondary">
                <RiSparklingLine aria-hidden className="size-3.5 shrink-0 text-accent-600" />
                <span>
                  Paste your PRD or attach files below. Proposed atomic work items always require your confirmation before anything is created.
                </span>
              </div>
            )}

            {!activeSessionId && messages.length === 0 && !connected ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-6">
                <div className="flex max-w-md flex-col gap-1 text-center">
                  <h2 className="text-title-3-semibold text-text-primary">
                    {selectedWs ? `Workspace chat · ${selectedWs}` : "Select a workspace"}
                  </h2>
                  <p className="text-body-2-regular text-text-secondary">
                    Choose how you want to start.
                  </p>
                </div>
                <div className="grid w-full max-w-lg grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={!selectedWs}
                    onClick={() => startFreshChat("intake", selectedWs)}
                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-border-button-default bg-background-secondary-default p-4 text-start outline-none transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:opacity-50"
                  >
                    <span className="inline-flex size-8 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
                      <RiSparklingLine aria-hidden className="size-4" />
                    </span>
                    <span className="text-body-medium text-text-primary">Break down a PRD</span>
                    <span className="text-caption-1-regular text-text-secondary">
                      Split a large request into atomic work items with tags and confirmation.
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!selectedWs}
                    onClick={() => startFreshChat("general", selectedWs)}
                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-border-button-default bg-background-secondary-default p-4 text-start outline-none transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:opacity-50"
                  >
                    <span className="inline-flex size-8 items-center justify-center rounded-xl bg-background-primary-default text-foreground-icon-secondary">
                      <RiChat3Line aria-hidden className="size-4" />
                    </span>
                    <span className="text-body-medium text-text-primary">General chat</span>
                    <span className="text-caption-1-regular text-text-secondary">
                      Ask questions, inspect repos, or explore the workspace.
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <AgentChatView
                key={JSON.stringify([selectedWs, activeSessionId])}
                sessionId={activeSessionId}
                workspace={selectedWs}
                sessionUsageUrl={activeSessionId
                  ? `/api/workspaces/${encodeURIComponent(selectedWs)}/sessions/${encodeURIComponent(activeSessionId)}/usage`
                  : undefined}
                branch={(() => {
                  const target = workspaces.find((w) => w.id === selectedWs)?.targets?.[0];
                  return target?.current_branch ?? target?.base_branch ?? undefined;
                })()}
                branchControl={
                  selectedWs ? (
                    <WorkspaceBranchPicker
                      workspace={selectedWs}
                      variant="compact"
                      currentBranch={(() => {
                        const target = workspaces.find((w) => w.id === selectedWs)?.targets?.[0];
                        return target?.current_branch ?? target?.base_branch ?? undefined;
                      })()}
                      onSwitched={() => void onWorkspacesChanged()}
                    />
                  ) : undefined
                }
                resourcesControl={
                  selectedWs ? (
                    <ContextResourcesPicker
                      workspace={selectedWs}
                      onManageResources={() =>
                        setPanelMode({
                          kind: "files",
                          wsId: selectedWs,
                          tab: "context_resources",
                        })
                      }
                      onOpenEmbeddingSettings={onOpenEmbeddingSettings}
                    />
                  ) : undefined
                }
                onOpenLocalFile={selectedWs ? openFilePreviewTab : undefined}
                onOpenCitation={selectedWs ? openCitationTab : undefined}
                onReviewChanges={openDiffReviewTab}
                itemId={WORKSPACE_ITEM_KEY}
                theme={theme}
                messages={messages}
                pendingApprovals={pendingApprovals}
                approvalLevel={approvalLevel}
                currentModel={currentModel}
                availableModels={availableModels}
                currentRunner={activeRunner}
                thinkingLevel={thinkingLevel}
                activeTurn={activeTurn}
                liveThinking={liveThinking}
                liveText={liveText}
                liveCitations={liveCitations}
                readOnly={Boolean(activeSession?.archived)}
                connected={connected}
                disconnectedPlaceholder={
                  connectionState === "reconnecting" ? "Reconnecting to agent…"
                    : connectionState === "closed" || connectionState === "disconnected" ? "Agent disconnected"
                    : undefined
                }
                queuedPrompts={queuedPrompts}
                onRemoveQueuedPrompt={(id) => {
                  const ws = socketRef.current;
                  if (ws?.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: "remove_queued_prompt", id }));
                  }
                }}
                attachmentUploadUrl={`/api/workspaces/${encodeURIComponent(selectedWs)}/attachments`}
                onSendMessage={sendMessage}
                onChangeRunner={(runner) => {
                  socketRef.current?.send(
                    JSON.stringify({ type: "switch_runner", runner }),
                  );
                }}
                onAnswerApproval={(requestId, decision, answers) => {
                  socketRef.current?.send(
                    JSON.stringify({
                      type: "answer_approval",
                      request_id: requestId,
                      decision,
                      answers,
                    }),
                  );
                }}
                onChangeApprovalLevel={(level) => {
                  setApprovalLevel(level);
                  socketRef.current?.send(
                    JSON.stringify({ type: "set_approval_level", level }),
                  );
                }}
                onChangeModel={(model) => {
                  setCurrentModel(model);
                  socketRef.current?.send(JSON.stringify({ type: "set_model", model }));
                }}
                onChangeThinkingLevel={(level) => {
                  setThinkingLevel(level);
                  socketRef.current?.send(
                    JSON.stringify({ type: "set_thinking_level", level }),
                  );
                }}
                onInterrupt={() => {
                  socketRef.current?.send(JSON.stringify({ type: "interrupt" }));
                }}
                renderToolCall={(call, result) => {
                  const isTool = (name: string) =>
                    call.name === name ||
                    call.name.endsWith(`__${name}`) ||
                    call.name.endsWith(`_${name}`) ||
                    call.name.endsWith(`/${name}`) ||
                    call.name.endsWith(`:${name}`) ||
                    call.name.endsWith(`.${name}`);
                  if (isTool("propose_branch_switch")) {
                    const proposal =
                      parseProposedBranchSwitch(call.input) ??
                      (result && !result.is_error ? parseProposedBranchSwitch(result.output) : null);
                    if (!proposal) return null;
                    const target = workspaces.find((w) => w.id === selectedWs)?.targets?.[0];
                    return (
                      <ProposedBranchSwitchCard
                        workspace={selectedWs}
                        currentBranch={target?.current_branch ?? target?.base_branch ?? undefined}
                        proposal={proposal}
                        onSwitched={() => void onWorkspacesChanged()}
                      />
                    );
                  }
                  if (!isTool("propose_work_items")) return null;
                  const parsed =
                    parseProposedWorkItems(call.input) ??
                    (result && !result.is_error ? parseProposedWorkItems(result.output) : null);
                  if (!parsed) return null;
                  return (
                    <ProposedWorkItemsCard
                      key={call.call_id}
                      workspace={selectedWs}
                      sessionId={activeSessionId ?? undefined}
                      callId={call.call_id}
                      sourceSummary={parsed.sourceSummary}
                      initialItems={parsed.items}
                      existingTags={existingTags}
                      onCreated={onWorkItemsCreated}
                      onSelectWorkItem={onSelectWorkItem}
                    />
                  );
                }}
              />
            )}
            </div>

            {rightPanelOpen && (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize terminal panel"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setIsDraggingSplit(true);
                  }}
                  className={cx(
                    "group relative w-1 shrink-0 cursor-col-resize select-none transition-colors duration-150",
                    isDraggingSplit
                      ? "bg-accent-500"
                      : "bg-transparent hover:bg-accent-500/50",
                  )}
                />
                <div
                  style={{ width: `${rightPanelWidthPct}%` }}
                  className="flex min-h-0 min-w-[240px] max-w-[75%] shrink-0 overflow-hidden"
                >
                  <WorkspaceRightPanel
                    tabs={currentRightTabs}
                    activeTabId={currentActiveRightTabId}
                    theme={theme}
                    pullRequests={pullRequests}
                    onSelectTab={(id) => {
                      if (!selectedWs) return;
                      setActiveRightTabByWs((prev) => ({ ...prev, [selectedWs]: id }));
                    }}
                    onCloseTab={closeRightTab}
                    onNewTerminal={() => openNewTerminalTab(selectedWs)}
                    onCollapse={() => setRightPanelOpen(false)}
                    onOpenInDirectory={({ targetId, path, line }) => {
                      if (!selectedWs) return;
                      setPanelMode({
                        kind: "files",
                        wsId: selectedWs,
                        tab: "directory",
                        file: { ref: `${targetId}/${path}`, line },
                      });
                    }}
                  />
                </div>
              </>
            )}
          </div>
        )}
      </section>

      <Modal
        isOpen={Boolean(agentPickTarget)}
        size="sm"
        onOpenChange={(open) => {
          if (!open) setAgentPickTarget(null);
        }}
      >
        <ModalHeader
          title={
            agentPickTarget?.purpose === "intake"
              ? "Choose an agent for PRD intake"
              : "Choose an agent for new chat"
          }
        />
        <ModalBody className="flex flex-col gap-3">
          <p className="text-caption-1-regular text-text-secondary">
            {agentPickTarget?.wsId
              ? `Starting in ${agentPickTarget.wsId}. You can switch agents anytime mid-session.`
              : "You can switch agents anytime mid-session."}
          </p>
          <div className="grid grid-cols-2 gap-2">
            {DEFAULT_CHAT_RUNNERS.map((runner) => {
              const isDefault = runner === (defaultRunner || "claude");
              return (
                <Button
                  key={runner}
                  variant="secondary"
                  size="medium"
                  className={cx(
                    "min-h-11 justify-start",
                    isDefault && "border-accent-500/60",
                  )}
                  onClick={() => {
                    if (agentPickTarget) {
                      launchFreshChatWithRunner(agentPickTarget.purpose, agentPickTarget.wsId, runner);
                    }
                  }}
                >
                  <AgentIcon runner={runner} size={16} />
                  <span>{agentLabel(runner)}</span>
                </Button>
              );
            })}
          </div>
        </ModalBody>
      </Modal>

      <Modal
        isOpen={Boolean(deleteTargetSession)}
        onOpenChange={(open) => {
          if (!open && !deletingSession) setDeleteTargetSession(null);
        }}
        size="sm"
      >
        <ModalHeader
          title={deleteTargetSession ? `Delete "${shortSessionTitle(deleteTargetSession.session)}"?` : "Delete chat?"}
          description="This permanently deletes the chat and its local history."
        />
        {deleteSessionError && (
          <ModalBody>
            <p role="alert" className="text-body-2-regular text-text-error-primary">{deleteSessionError}</p>
          </ModalBody>
        )}
        <ModalFooter>
          <Button variant="secondary" disabled={deletingSession} onClick={() => setDeleteTargetSession(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={deletingSession} onClick={() => void confirmDeleteSession()}>
            {deletingSession ? "Deleting…" : "Delete chat"}
          </Button>
        </ModalFooter>
      </Modal>

      <Modal
        isOpen={Boolean(deleteTargetWs)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargetWs(null);
        }}
        size="sm"
      >
        <ModalHeader
          title={`Remove "${deleteTargetWs ?? ""}" from Engineer?`}
          description="Your repositories and files on disk will not be deleted."
        />
        <ModalBody>
          <p className="text-body-2-regular text-text-secondary">
            This only unregisters the workspace from Engineer&apos;s configuration. You can re-add it anytime.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={deleting} onClick={() => setDeleteTargetWs(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={deleting}
            className="bg-text-error-primary hover:brightness-95"
            onClick={() => void confirmDeleteWorkspace()}
          >
            {deleting ? "Removing…" : "Remove from Engineer"}
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
