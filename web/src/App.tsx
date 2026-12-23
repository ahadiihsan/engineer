import { reduceActivity } from "./utils/chatActivity";
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Focusable } from "react-aria-components";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowRightLine,
  RiBugLine,
  RiChat3Line,
  RiCheckLine,
  RiCloseLine,
  RiCodeSSlashLine,
  RiCollapseDiagonalLine,
  RiEditLine,
  RiExpandDiagonalLine,
  RiEyeLine,
  RiEyeOffLine,
  RiFileList3Line,
  RiFolder3Line,
  RiGitRepositoryLine,
  RiHistoryLine,
  RiLayoutRightLine,
  RiTerminalBoxLine,
  RiListCheck2,
  RiLockLine,
  RiRefreshLine,
  RiSearchLine,
  RiShieldCheckLine,
  RiSparklingLine,
  RiStopCircleLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Input } from "@/components/base/input/input";
import {
  AlertDialog,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "@/components/base/modal/modal";
import { Popover, PopoverHeader, PopoverTrigger } from "@/components/base/popover/popover";
import { SearchField } from "@/components/base/search-field/search-field";
import { Select, SelectItem } from "@/components/base/select/select";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Switch } from "@/components/base/switch/switch";
import { Textarea } from "@/components/base/textarea/textarea";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { ThemeToggle, useThemeMode } from "@/components/application/theme/theme-toggle";
import { cx } from "@/utils/cx";
import { AgentIcon, agentLabel } from "./components/AgentIcon";
import { AgentChatView, type AgentChatSuggestion } from "./components/AgentChatView";
import { AgentPickerModal } from "./components/AgentPickerModal";
import { NewWorkItemModal, type PendingWorkItemFile } from "./components/NewWorkItemModal";
import { ReviewBoardView, type ReviewArtifactState } from "./components/ReviewBoardView";
import { EngineerSettings, WorkspaceSettings, type SettingsTab } from "./components/WorkspaceSettings";
import { TagChip, TagInput, normalizeTags } from "./components/TagInput";
import { WorkspaceChatView, type WorkspaceChatLaunch } from "./components/WorkspaceChatView";
import { WorkspaceRightPanel, type RightPanelTab } from "./components/WorkspaceRightPanel";
import { AddWorkspaceModal, WorkspaceEmptyState } from "./components/WorkspaceEmptyState";
import { connectChat, type ChatConnectionState } from "./utils/chatConnection";
import { formatBytes, uploadWorkItemAttachment } from "./utils/attachments";
import { GcloudAuthModal } from "./components/GcloudSettings";
import { AgentLimitsMenu } from "./components/AgentLimitsMenu";
import { StageArtifactReveal } from "./components/StageGeneration";
import { BriefView } from "./components/BriefView";
import { DashboardView } from "./components/DashboardView";
import { TaskList } from "./components/TaskList";
import { TaskDiffReview } from "./components/TaskDiffReview";
import { RichMarkdown, extractMarkdownHeadings, type LocalFileCitation } from "./components/RichMarkdown";
import { PullRequestLinks } from "./components/PullRequestLinks";
import { streamVerification, VerificationConsole, type VerificationState } from "./components/VerificationConsole";
import {
  AgentLimit,
  AgentLimitsResponse,
  AgentSetting,
  ChatApprovalLevel,
  ChatCitation,
  ChatMessage,
  ChatModelOption,
  ChatQueuedPrompt,
  ContextManifest,
  DashboardSummary,
  GcloudStatus,
  GitHubAssignee,
  NavigationLayout,
  PendingApproval,
  ReadmeView,
  STAGES,
  SessionMode,
  SessionRecord,
  Stage,
  TaskAgentConfig,
  TaskAgentMode,
  TicketCard,
  TicketPriority,
  TicketSeverity,
  TicketStatus,
  WorkItemSummary,
  WorkType,
  WorkspaceSummary,
} from "./types";

type WorkTab = "overview" | "inquiry" | "brief" | "spec" | "design" | "tasks" | "verify";

type AgentScope = { kind: "stage" } | { kind: "work" } | { kind: "ticket"; file: string };

const sessionScopeLabel = (session: SessionRecord) => session.ticket ?? session.stage ?? "Whole work item";

const IcmWorkspaceView = lazy(() => import("./icm/IcmWorkspaceView"));

const MAIN_NAVIGATION = [
  { id: "dashboard", label: "Dashboard", path: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z" },
  { id: "workspaces", label: "Workspaces", path: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" },
  { id: "board", label: "Board", path: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 8v8 M12 8v5 M16 8v7" },
  { id: "settings", label: "Settings", path: "M10 3h4l.6 2.4 1.9 1.1 2.4-.7 2 3.4-1.8 1.7v2.2l1.8 1.7-2 3.4-2.4-.7-1.9 1.1L14 21h-4l-.6-2.4-1.9-1.1-2.4.7-2-3.4 1.8-1.7v-2.2L3.1 9.2l2-3.4 2.4.7 1.9-1.1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z" },
  { id: "icm", label: "ICM", path: "M3 3h6v6H3z M15 3h6v6h-6z M9 15h6v6H9z M9 6h6 M6 9v5a4 4 0 0 0 3 4 M18 9v5a4 4 0 0 1-3 4" },
] as const;

function SidebarOutlineIcon({ path, className }: { path: string; className: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

const sidebarTogglePath = "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M9 4v16";

type MainSection = (typeof MAIN_NAVIGATION)[number]["id"];

const NAVIGATION_LAYOUT_KEY = "engineer.navigationLayout";
const SIDEBAR_COLLAPSED_KEY = "engineer.sidebarCollapsed";
const ACTIVE_SECTION_KEY = "engineer.activeSection";
const BOARD_VIEW_KEY = "engineer.boardView";

function readActiveSection(): MainSection {
  try {
    const saved = window.sessionStorage.getItem(ACTIVE_SECTION_KEY);
    return MAIN_NAVIGATION.some((item) => item.id === saved) ? (saved as MainSection) : "board";
  } catch {
    return "board";
  }
}

function readBoardView(): "board" | "review" {
  try {
    return window.sessionStorage.getItem(BOARD_VIEW_KEY) === "review" ? "review" : "board";
  } catch {
    return "board";
  }
}

function readNavigationLayout(): NavigationLayout {
  try {
    return window.localStorage.getItem(NAVIGATION_LAYOUT_KEY) === "sidebar" ? "sidebar" : "topbar";
  } catch {
    return "topbar";
  }
}

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

const COMMAND_RUNNERS = ["codex", "claude", "agy", "opencode", "deepseek", "commandcode"] as const;
const CHAT_CAPABLE_RUNNERS = new Set(["claude", "codex", "agy", "opencode", "commandcode"]);
const supportsChatMode = (r: string) => CHAT_CAPABLE_RUNNERS.has(r);
const getSavedRunnerModel = (r: string): string | null => {
  try {
    return window.localStorage.getItem(`engineer.model.${r}`);
  } catch {
    return null;
  }
};
const saveRunnerModel = (r: string, model: string) => {
  try {
    window.localStorage.setItem(`engineer.model.${r}`, model);
  } catch {
    // ignore storage quota errors
  }
};
const SELECTED_WORKSPACES_KEY = "engineer.selectedWorkspaces";
const getSavedWorkspaces = (): string[] => {
  try {
    const raw = window.localStorage.getItem(SELECTED_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
};
const saveSelectedWorkspaces = (ids: string[]) => {
  try {
    window.localStorage.setItem(SELECTED_WORKSPACES_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
};
const cacheRunnerModels = (r: string, models: ChatModelOption[]) => {
  if (!models.length) return;
  try {
    window.localStorage.setItem(`engineer.models.${r}`, JSON.stringify(models));
  } catch {
    // ignore storage quota errors
  }
};
const actionFocus = "text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring";

function WorkTypeIcon({ type, className }: { type: WorkType; className?: string }) {
  return type === "FEATURE" ? (
    <RiSparklingLine aria-hidden className={cx("size-3.5 shrink-0 text-accent-500", className)} />
  ) : (
    <RiBugLine aria-hidden className={cx("size-3.5 shrink-0 text-foreground-icon-secondary", className)} />
  );
}

function WorkTypeBadge({ type }: { type: WorkType }) {
  return (
    <span className={cx(
      "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-caption-1-medium font-mono",
      type === "FEATURE" ? "bg-accent-50 text-accent-600" : "bg-background-tertiary-default text-text-secondary"
    )}>
      <WorkTypeIcon type={type} className="size-3" />
      {type}
    </span>
  );
}

function isClosedGitHubIssue(item: WorkItemSummary | undefined) {
  return item?.github_issue_state?.toLowerCase() === "closed";
}

function GitHubIssueTypeBadge({ type }: { type: string }) {
  const normalized = type.trim().toLowerCase();
  const tone =
    normalized === "bug" || normalized === "error"
      ? "bg-status-rose-background text-status-rose-text"
      : normalized === "feature" || normalized === "enhancement"
        ? "bg-accent-50 text-accent-600"
        : normalized === "task"
          ? "bg-status-yellow-background text-status-yellow-text"
          : "bg-background-tertiary-default text-text-secondary";
  return (
    <span className={cx("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-caption-2-medium", tone)}>
      {type}
    </span>
  );
}

function GitHubAssigneeStack({
  assignees,
  className,
}: {
  assignees: GitHubAssignee[];
  className?: string;
}) {
  if (assignees.length === 0) return null;
  const shown = assignees.slice(0, 2);
  const extra = assignees.length - shown.length;
  return (
    <span
      title={`Assigned to ${assignees.map((assignee) => assignee.login).join(", ")}`}
      className={cx("inline-flex shrink-0 items-center", className)}
    >
      <span className="flex -space-x-1.5">
        {shown.map((assignee) => (
          <span
            key={assignee.login}
            className="relative inline-flex size-5 items-center justify-center overflow-hidden rounded-full border border-background-primary-default bg-background-tertiary-default text-caption-2-medium uppercase text-text-secondary"
          >
            {assignee.login.slice(0, 1)}
            {assignee.avatar_url && (
              <img
                src={assignee.avatar_url}
                alt={assignee.login}
                loading="lazy"
                className="absolute size-full object-cover"
                onError={(event) => event.currentTarget.remove()}
              />
            )}
          </span>
        ))}
        {extra > 0 && (
          <span className="inline-flex size-5 items-center justify-center rounded-full border border-background-primary-default bg-background-tertiary-default text-caption-2-medium text-text-tertiary">
            +{extra}
          </span>
        )}
      </span>
    </span>
  );
}

function cleanCitationPath(raw: string): string {
  return raw.split("#")[0].replace(/:\d+(?:-\d+)?(?::\d+)?$/, "");
}

function positiveLineNumber(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const line = Math.trunc(value);
  return line > 0 ? line : undefined;
}

export function App() {
  const theme = useThemeMode();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false);
  const [addWorkspaceOpen, setAddWorkspaceOpen] = useState(false);
  const [selectedWorkspaces, setSelectedWorkspaces] = useState<string[]>(getSavedWorkspaces);
  const [items, setItems] = useState<WorkItemSummary[]>([]);
  const [ticketCards, setTicketCards] = useState<TicketCard[]>([]);
  const [selectedRef, setSelectedRef] = useState<{ workspace: string; itemId: string } | null>(null);
  const selectedId = selectedRef?.itemId ?? null;
  const selectedItem = selectedRef
    ? items.find(
        (item) => item.id === selectedRef.itemId && (item.workspace ?? "") === selectedRef.workspace,
      ) ?? null
    : null;
  const primaryWs = selectedWorkspaces[0] ?? workspaces[0]?.id ?? "";
  const activeWs =
    selectedItem?.workspace ??
    (selectedRef && selectedWorkspaces.includes(selectedRef.workspace) ? selectedRef.workspace : primaryWs);
  const selectedDraft = Boolean(selectedItem?.draft);
  const selectedDraftRef = useRef(selectedDraft);
  selectedDraftRef.current = selectedDraft;
  const [selectedTicketFile, setSelectedTicketFile] = useState<string | null>(null);
  const [manifest, setManifest] = useState<ContextManifest | null>(null);

  const [activeSection, setActiveSection] = useState<MainSection>(readActiveSection);
  const [icmDirty, setIcmDirty] = useState(false);
  const [pendingSection, setPendingSection] = useState<MainSection | null>(null);
  const pagePanelRef = useRef<HTMLDivElement>(null);
  const [navigationLayout, setNavigationLayout] = useState(readNavigationLayout);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const sidebarExpandIconRef = useRef<HTMLDivElement>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [activeView, setActiveView] = useState<"board" | "review">(readBoardView);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(ACTIVE_SECTION_KEY, activeSection);
    } catch {
      // ignore storage errors
    }
  }, [activeSection]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(BOARD_VIEW_KEY, activeView);
    } catch {
      // ignore storage errors
    }
  }, [activeView]);
  const [boardFilter, setBoardFilter] = useState<"all" | "FEATURE" | "ISSUE" | "gate">("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [agentSettings, setAgentSettings] = useState<AgentSetting[] | null>(null);
  const [agentLimits, setAgentLimits] = useState<AgentLimit[]>([]);
  const [agentLimitsLoading, setAgentLimitsLoading] = useState(false);
  const visibleAgentRunners = useMemo(
    () => (agentSettings ? agentSettings.filter((a) => a.available && a.enabled).map((a) => a.id) : [...COMMAND_RUNNERS]),
    [agentSettings],
  );
  const defaultWorkspaceRunner = visibleAgentRunners[0] ?? "codex";
  const visibleRunners = useMemo(() => [...visibleAgentRunners, "shell"], [visibleAgentRunners]);
  const mainNavigationRef = useRef<HTMLElement>(null);
  const boardSearchInputRef = useRef<HTMLInputElement>(null);
  const reviewBoardTriggerRef = useRef<HTMLButtonElement>(null);
  const selectedWorkspacesRef = useRef<string[]>(selectedWorkspaces);
  selectedWorkspacesRef.current = selectedWorkspaces;
  const activeWsRef = useRef(activeWs);
  activeWsRef.current = activeWs;

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [newMenuStep, setNewMenuStep] = useState<"root" | "workspace">("root");
  const [newMenuWsQuery, setNewMenuWsQuery] = useState("");
  const [pendingChatLaunch, setPendingChatLaunch] = useState<WorkspaceChatLaunch | null>(null);
  const [githubIssueRefreshing, setGithubIssueRefreshing] = useState(false);
  const [draftRefresh, setDraftRefresh] = useState<{
    workspace: string;
    busy: boolean;
    message?: string;
    error?: boolean;
  }>();
  const currentDraftRefresh = draftRefresh?.workspace === activeWs ? draftRefresh : undefined;
  const [activeIntakeCol, setActiveIntakeCol] = useState<"draft" | "planning">("planning");
  const [activeExecCol, setActiveExecCol] = useState<"in_progress" | "delivery">("in_progress");

  const [movingDraft, setMovingDraft] = useState(false);
  const [verifyFailOpen, setVerifyFailOpen] = useState(false);
  const [verifyFailReason, setVerifyFailReason] = useState("");
  const [verifyRewindStage, setVerifyRewindStage] = useState<Stage>("design");
  const [verifyFailBusy, setVerifyFailBusy] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [verificationRun, setVerificationRun] = useState<VerificationState | null>(null);
  const [verificationVisible, setVerificationVisible] = useState(false);
  const verificationRunning = useRef(false);
  const itemVerification = verificationRun?.workspace === activeWs && verificationRun.itemId === selectedId
    ? verificationRun
    : null;
  const showVerification = verificationVisible && itemVerification !== null;
  const [detailPane, setDetailPane] = useState<"document" | "sessions">("document");
  const [agentPanelExpanded, setAgentPanelExpanded] = useState<boolean>(false);
  const agentPanelOpen = detailPane === "sessions";
  const [agentScope, setAgentScope] = useState<AgentScope>({ kind: "stage" });
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const ptyConnectTimer = useRef<number | undefined>(undefined);
  const panelHeadingRef = useRef<HTMLHeadingElement>(null);
  const panelTriggerRef = useRef<HTMLElement | null>(null);
  const [artifactLoading, setArtifactLoading] = useState(false);
  const [artifactStatus, setArtifactStatus] = useState<"idle" | "loading" | "loaded" | "missing" | "error">("idle");
  const [artifactError, setArtifactError] = useState<string>("");
  const [reviewArtifact, setReviewArtifact] = useState<ReviewArtifactState | null>(null);
  const [reviewRefreshVersion, setReviewRefreshVersion] = useState(0);
  const [activeFile, setActiveFile] = useState<string>("README.md");
  const [fileContent, setFileContent] = useState<string>("");
  const [readmeView, setReadmeView] = useState<ReadmeView | null>(null);
  const [workTab, setWorkTab] = useState<WorkTab>("overview");
  const [stageVisit, setStageVisit] = useState(0);
  const [artifactMode, setArtifactMode] = useState<"hybrid" | "raw">("hybrid");
  const [rawEditing, setRawEditing] = useState<boolean>(false);
  const [docSearchQuery, setDocSearchQuery] = useState<string>("");
  const [parityWarnings, setParityWarnings] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [savedFlash, setSavedFlash] = useState<string>("");

  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>("home");
  const [sessionLog, setSessionLog] = useState<string>("");
  const [sessionReopenFilter, setSessionReopenFilter] = useState<"stage" | "all" | "active">("stage");
  const [sessionSearchQuery, setSessionSearchQuery] = useState<string>("");
  const [pendingAgentScope, setPendingAgentScope] = useState<AgentScope | null>(null);

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newKind, setNewKind] = useState<WorkType>("FEATURE");
  const [gcloudStatus, setGcloudStatus] = useState<GcloudStatus | null>(null);
  const [checkingGcloud, setCheckingGcloud] = useState(false);
  const [gcloudModalOpen, setGcloudModalOpen] = useState(false);
  const [disablingGcloud, setDisablingGcloud] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("agents");
  const [newId, setNewId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDraft, setNewDraft] = useState(false);
  const [newTags, setNewTags] = useState<string[]>([]);
  const [newWorkspace, setNewWorkspace] = useState<string>("");
  const [pendingNewFiles, setPendingNewFiles] = useState<PendingWorkItemFile[]>([]);
  const [createAttempted, setCreateAttempted] = useState(false);
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const newIdRef = useRef<HTMLInputElement>(null);
  const newTitleRef = useRef<HTMLInputElement>(null);

  const [runner, setRunner] = useState("codex");
  const [preferredMode, setPreferredMode] = useState<SessionMode>("chat");
  const [sessionViewMode, setSessionViewMode] = useState<SessionMode>("terminal");
  const [ptyConnected, setPtyConnected] = useState(false);
  const [chatConnectionState, setChatConnectionState] = useState<ChatConnectionState>("idle");
  const chatConnected = chatConnectionState === "connected";
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatPendingApprovals, setChatPendingApprovals] = useState<PendingApproval[]>([]);
  const [chatApprovalLevel, setChatApprovalLevel] = useState<ChatApprovalLevel>("ask");
  const [chatCurrentModel, setChatCurrentModel] = useState<string | null>(null);
  const [chatBranch, setChatBranch] = useState<string | undefined>();
  const [chatCurrentRunner, setChatCurrentRunner] = useState<string>("claude");
  const [chatThinkingLevel, setChatThinkingLevel] = useState<string | null>(null);
  const [chatAvailableModels, setChatAvailableModels] = useState<ChatModelOption[]>([]);
  const [chatActiveTurn, setChatActiveTurn] = useState(false);
  const [chatQueuedPrompts, setChatQueuedPrompts] = useState<ChatQueuedPrompt[]>([]);
  const [chatLiveThinking, setChatLiveThinking] = useState("");
  const [chatLiveText, setChatLiveText] = useState("");
  const [chatLiveCitations, setChatLiveCitations] = useState<ChatCitation[]>([]);
  const [chatRightPanelOpen, setChatRightPanelOpen] = useState(false);
  const [chatRightTabs, setChatRightTabs] = useState<RightPanelTab[]>([]);
  const [chatActiveRightTabId, setChatActiveRightTabId] = useState<string | null>(null);

  const termElRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const replayElRef = useRef<HTMLDivElement | null>(null);
  const replayTermRef = useRef<Terminal | null>(null);
  const replayFitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const chatWsRef = useRef<WebSocket | null>(null);
  const chatConnectionRef = useRef<ReturnType<typeof connectChat> | null>(null);
  const stageAutoOpenKeyRef = useRef<string | null>(null);
  const selectedRefRef = useRef(selectedRef);
  selectedRefRef.current = selectedRef;
  const itemsRequestRef = useRef(0);
  const itemsAbortRef = useRef<AbortController | null>(null);
  const manifestRequestRef = useRef(0);
  const manifestAbortRef = useRef<AbortController | null>(null);
  const agentLookupRef = useRef(0);
  const agentLookupAbortRef = useRef<AbortController | null>(null);
  const sessionInspectRequestRef = useRef(0);
  const sessionInspectAbortRef = useRef<AbortController | null>(null);
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const isCurrentItem = (wsId: string, itemId: string) =>
    activeWsRef.current === wsId && selectedIdRef.current === itemId;

  useEffect(() => {
    setChatConnectionState("idle");
    return () => {
      chatConnectionRef.current?.close();
      chatConnectionRef.current = null;
      agentLookupAbortRef.current?.abort();
      agentLookupAbortRef.current = null;
      sessionInspectAbortRef.current?.abort();
      sessionInspectAbortRef.current = null;
    };
  }, [activeWs, selectedId]);

  useEffect(() => {
    if (workspacesLoaded) {
      saveSelectedWorkspaces(selectedWorkspaces);
    }
  }, [selectedWorkspaces, workspacesLoaded]);

  const fetchWorkspaces = useCallback(async () => {
    const res = await fetch("/api/workspaces");
    if (!res.ok) return;
    const data: WorkspaceSummary[] = await res.json();
    const validIds = new Set(data.map((w) => w.id));
    setWorkspaces(data);
    setWorkspacesLoaded(true);
    setItems((prev) => {
      const next = prev.filter((item) => !item.workspace || validIds.has(item.workspace));
      if (next.length !== prev.length) {
        setSelectedRef((sel) =>
          sel && !next.some((item) => item.id === sel.itemId && (item.workspace ?? "") === sel.workspace)
            ? null
            : sel,
        );
        return next;
      }
      return prev;
    });
    setTicketCards((prev) => {
      const next = prev.filter((card) => !card.workspace || validIds.has(card.workspace));
      return next.length === prev.length ? prev : next;
    });
    setSelectedWorkspaces((prev) => {
      const valid = prev.filter((id) => validIds.has(id));
      if (valid.length > 0) return valid;
      const active = data.find((w) => w.active)?.id;
      if (active) return [active];
      return data[0] ? [data[0].id] : [];
    });
  }, []);

  const fetchAgentLimits = useCallback(async (refresh = false) => {
    setAgentLimitsLoading(true);
    try {
      const res = await fetch(refresh ? "/api/agents/limits?refresh=1" : "/api/agents/limits");
      if (!res.ok) return;
      const data: AgentLimitsResponse = await res.json();
      setAgentLimits(data.agents ?? []);
    } finally {
      setAgentLimitsLoading(false);
    }
  }, []);

  const fetchDashboard = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const res = await fetch("/api/dashboard");
      if (!res.ok) return;
      const data: DashboardSummary = await res.json();
      setDashboard(data);
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  const fetchItems = useCallback(async (wsTarget?: string | string[]): Promise<WorkItemSummary[] | null> => {
    itemsAbortRef.current?.abort();
    const requestId = ++itemsRequestRef.current;
    const targetList = Array.isArray(wsTarget)
      ? wsTarget
      : selectedWorkspacesRef.current.length > 0
        ? selectedWorkspacesRef.current
        : wsTarget
          ? [wsTarget]
          : [];
    if (targetList.length === 0) {
      itemsAbortRef.current = null;
      setItems([]);
      setTicketCards([]);
      return [];
    }
    const controller = new AbortController();
    itemsAbortRef.current = controller;
    try {
      const results = await Promise.all(
        targetList.map(async (wsId) => {
          const [itemsRes, ticketsRes] = await Promise.all([
            fetch(`/api/work-items?workspace=${encodeURIComponent(wsId)}`, { signal: controller.signal }),
            fetch(`/api/tickets?workspace=${encodeURIComponent(wsId)}`, { signal: controller.signal }),
          ]);
          const [nextItems, nextTickets] = await Promise.all([
            itemsRes.ok ? (itemsRes.json() as Promise<WorkItemSummary[]>) : [],
            ticketsRes.ok ? (ticketsRes.json() as Promise<TicketCard[]>) : [],
          ]);
          return {
            items: nextItems.map((it) => ({ ...it, workspace: wsId })),
            tickets: nextTickets.map((t) => ({ ...t, workspace: wsId })),
          };
        }),
      );
      if (controller.signal.aborted || requestId !== itemsRequestRef.current) return null;
      const mergedItems = results.flatMap((r) => r.items);
      const mergedTickets = results.flatMap((r) => r.tickets);
      setItems(mergedItems);
      setTicketCards(mergedTickets);
      return mergedItems;
    } catch {
      return null;
    }
  }, []);

  const refreshDrafts = async () => {
    if (!activeWs || draftRefresh?.busy) return;
    const workspace = activeWs;
    setDraftRefresh({ workspace, busy: true, message: "Checking GitHub…" });
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/drafts/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) {
        throw new Error(result?.error ?? "Could not refresh drafts. Reload Engineer and try again.");
      }
      await fetchItems();
      const changes = [];
      if (result.imported > 0) changes.push(result.imported === 1 ? "1 new draft." : `${result.imported} new drafts.`);
      if (result.updated > 0) changes.push(result.updated === 1 ? "1 work item updated." : `${result.updated} work items updated.`);
      const message = result.errors.length
        ? [...changes, "Some GitHub checks failed.", ...result.errors].join("\n")
        : changes.length ? changes.join(" ")
          : result.sources === 0 ? "No GitHub repositories or Projects were found for this workspace."
            : "No new drafts or GitHub updates.";
      setDraftRefresh({ workspace, busy: false, message, error: result.errors.length > 0 });
    } catch (error) {
      setDraftRefresh({
        workspace,
        busy: false,
        message: error instanceof Error ? error.message : "Could not refresh drafts.",
        error: true,
      });
    }
  };

  const artifactTarget = useRef("");
  const artifactRequest = useRef(0);

  const fetchManifest = useCallback(async (wsId: string, itemId: string) => {
    manifestAbortRef.current?.abort();
    const requestId = ++manifestRequestRef.current;
    const controller = new AbortController();
    manifestAbortRef.current = controller;
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/manifest?workspace=${encodeURIComponent(wsId)}`,
        { signal: controller.signal },
      );
      if (!res.ok) return;
      const data: ContextManifest = await res.json();
      if (
        !controller.signal.aborted &&
        requestId === manifestRequestRef.current &&
        activeWsRef.current === wsId &&
        selectedIdRef.current === itemId
      ) {
        setManifest(data);
      }
    } catch {
      // Ignore aborted or transient manifest reads.
    }
  }, []);

  const fetchSessions = useCallback(async (wsId: string, itemId: string, signal?: AbortSignal): Promise<SessionRecord[] | null> => {
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/sessions?workspace=${encodeURIComponent(wsId)}`,
        { signal },
      );
      if (!res.ok) return null;
      const records: SessionRecord[] = await res.json();
      if (!signal?.aborted && activeWsRef.current === wsId && selectedIdRef.current === itemId) setSessions(records);
      return records;
    } catch {
      return null;
    }
  }, []);

  const refreshArtifact = useCallback(async (wsId: string, itemId: string, file: string) => {
    const target = JSON.stringify([wsId, itemId, file]);
    if (artifactTarget.current !== target) return;
    const request = ++artifactRequest.current;
    const [artifactResult, readme] = await Promise.all([
      fetch(`/api/work-items/${encodeURIComponent(itemId)}/artifact?workspace=${encodeURIComponent(wsId)}&file=${encodeURIComponent(file)}`)
        .then(async (res) => {
          if (res.ok) {
            const payload = await res.json();
            return { status: "loaded" as const, content: (payload.content ?? "") as string, error: "" };
          }
          if (res.status === 404) {
            return { status: "missing" as const, content: "", error: "" };
          }
          const payload = await res.json().catch(() => null);
          return {
            status: "error" as const,
            content: null,
            error: (payload?.error as string) || `Could not load ${file} (HTTP ${res.status}).`,
          };
        })
        .catch(() => ({
          status: "error" as const,
          content: null,
          error: `Could not load ${file}.`,
        })),
      fetch(`/api/work-items/${encodeURIComponent(itemId)}/readme?workspace=${encodeURIComponent(wsId)}`)
        .then(async (res) => res.ok ? await res.json() as ReadmeView : null)
        .catch(() => null),
    ]);
    if (request !== artifactRequest.current || target !== artifactTarget.current) return;
    setArtifactLoading(false);
    setArtifactStatus(artifactResult.status);
    setArtifactError(artifactResult.error);
    if (!rawEditingRef.current && artifactResult.content !== null) {
      setFileContent(artifactResult.content);
    }
    if (readme) setReadmeView(readme);
  }, []);

  const loadArtifact = useCallback(
    async (wsId: string, itemId: string, file: string) => {
      const target = JSON.stringify([wsId, itemId, file]);
      if (target !== artifactTarget.current) {
        setFileContent("");
        setArtifactLoading(true);
        setArtifactStatus("loading");
        setArtifactError("");
      }
      artifactTarget.current = target;
      setActiveFile(file);
      setRawEditing(false);
      rawEditingRef.current = false;
      await refreshArtifact(wsId, itemId, file);
    },
    [refreshArtifact]
  );

  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const drawerOpenRef = useRef<boolean>(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const activeFileRef = useRef<string>(activeFile);
  activeFileRef.current = activeFile;
  const rawEditingRef = useRef<boolean>(rawEditing);
  rawEditingRef.current = rawEditing;

  const checkGcloudStatus = useCallback(async (openModalIfUnauthenticated: boolean) => {
    setCheckingGcloud(true);
    try {
      const res = await fetch("/api/settings/gcloud/status");
      if (!res.ok) return;
      const status: GcloudStatus = await res.json();
      setGcloudStatus(status);
      if (openModalIfUnauthenticated && !status.authenticated) {
        setGcloudModalOpen(true);
      } else if (status.authenticated) {
        setGcloudModalOpen(false);
      }
    } finally {
      setCheckingGcloud(false);
    }
  }, []);

  const disableGcloud = useCallback(async () => {
    setDisablingGcloud(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gcloud_enabled: false }),
      });
      if (res.ok) {
        setGcloudModalOpen(false);
        setSettingsVersion((v) => v + 1);
      }
    } finally {
      setDisablingGcloud(false);
    }
  }, []);

  useEffect(() => {
    fetchWorkspaces();
    void fetchAgentLimits(false);
    const interval = window.setInterval(() => {
      void fetchAgentLimits(false);
    }, 60_000);
    return () => window.clearInterval(interval);
  }, [fetchWorkspaces, fetchAgentLimits]);

  useEffect(() => {
    let disposed = false;
    const checkOnStartup = async () => {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok || disposed) return;
        const data: { gcloud?: { enabled?: boolean }; agents?: AgentSetting[] } = await res.json();
        if (!disposed && data.agents) {
          setAgentSettings(data.agents);
        }
        if (!disposed && data.gcloud?.enabled) {
          await checkGcloudStatus(true);
        }
      } catch {
        // Ignore startup check errors when server is unreachable.
      }
    };
    void checkOnStartup();
    return () => {
      disposed = true;
    };
  }, [checkGcloudStatus]);

  const selectedWorkspacesKey = selectedWorkspaces.join("\0");

  useEffect(() => {
    if (selectedWorkspaces.length === 0) {
      void fetchItems([]);
      return;
    }
    void fetchItems(selectedWorkspaces);

    let timer: number | undefined;
    const scheduleRefresh = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void fetchItems(selectedWorkspacesRef.current);
        void fetchDashboard();
        setReviewRefreshVersion((v) => v + 1);
        const id = selectedIdRef.current;
        const itemWs = activeWsRef.current;
        if (id && itemWs) {
          if (!selectedDraftRef.current) {
            void fetchManifest(itemWs, id);
            void fetchSessions(itemWs, id);
          }
          if (drawerOpenRef.current && !rawEditingRef.current) {
            void refreshArtifact(itemWs, id, activeFileRef.current);
          }
        }
      }, 120);
    };
    const sources = selectedWorkspaces.map((wsId) => {
      const events = new EventSource(`/api/events?workspace=${encodeURIComponent(wsId)}`);
      let hadError = false;
      events.onmessage = scheduleRefresh;
      events.onerror = () => {
        hadError = true;
      };
      events.onopen = () => {
        if (hadError) {
          hadError = false;
          scheduleRefresh();
        }
      };
      return events;
    });
    return () => {
      if (timer) window.clearTimeout(timer);
      for (const s of sources) s.close();
    };
  }, [selectedWorkspacesKey, fetchDashboard, fetchItems, fetchManifest, fetchSessions, refreshArtifact]);

  useEffect(() => {
    if (activeSection === "dashboard") {
      void fetchDashboard();
    }
  }, [activeSection, fetchDashboard]);

  useEffect(() => {
    setManifest(null);
    setSessions([]);
    if (activeWs && selectedId && !selectedDraft) {
      void fetchManifest(activeWs, selectedId);
      void fetchSessions(activeWs, selectedId);
    }
    return () => {
      manifestAbortRef.current?.abort();
    };
  }, [activeWs, selectedId, selectedDraft, fetchManifest, fetchSessions]);

  // Live PTY xterm.js lifecycle
  useEffect(() => {
    if (!drawerOpen || selectedSessionId !== "live" || !termElRef.current) return;
    if (termRef.current) {
      fitRef.current?.fit();
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      screenReaderMode: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      letterSpacing: 0,
      scrollback: 5000,
      fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: "#121316",
        foreground: "#F4F5F7",
        cursor: "#F26A2E",
        selectionBackground: "rgba(242, 106, 46, 0.28)",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(termElRef.current);
    fit.fit();
    term.focus();

    term.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "input", data }));
      }
    });

    termRef.current = term;
    fitRef.current = fit;

    let resizeTimer: number | undefined;
    const sendResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!termElRef.current?.clientWidth) return;
        fit.fit();
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      }, 50);
    };

    const observer = new ResizeObserver(sendResize);
    observer.observe(termElRef.current);
    return () => {
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [drawerOpen, selectedSessionId]);

  // Past session transcript replay
  useEffect(() => {
    if (!drawerOpen || selectedSessionId === "home" || selectedSessionId === "live" || !replayElRef.current) {
      if (replayTermRef.current) {
        replayTermRef.current.dispose();
        replayTermRef.current = null;
        replayFitRef.current = null;
      }
      return;
    }
    if (!replayTermRef.current) {
      const replay = new Terminal({
        disableStdin: true,
        cursorBlink: false,
        screenReaderMode: true,
        fontSize: 12.5,
        lineHeight: 1.35,
        letterSpacing: 0,
        scrollback: 5000,
        fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
        theme: {
          background: "#121316",
          foreground: "#F4F5F7",
        },
      });
      const fit = new FitAddon();
      replay.loadAddon(fit);
      replay.loadAddon(new WebLinksAddon());
      replay.open(replayElRef.current);
      fit.fit();
      replayTermRef.current = replay;
      replayFitRef.current = fit;
    }
    const replay = replayTermRef.current;
    replay.reset();
    replayFitRef.current?.fit();
    if (sessionLog) {
      replay.write(sessionLog);
    } else {
      replay.writeln("\x1b[90m(empty session log)\x1b[0m");
    }

    let resizeTimer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!replayElRef.current?.clientWidth) return;
        replayFitRef.current?.fit();
      }, 50);
    });
    observer.observe(replayElRef.current);
    return () => {
      window.clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [drawerOpen, selectedSessionId, sessionLog]);

  useEffect(() => {
    if (!drawerOpen && replayTermRef.current) {
      replayTermRef.current.dispose();
      replayTermRef.current = null;
      replayFitRef.current = null;
    }
  }, [drawerOpen]);

  useEffect(() => {
    if (drawerOpen && agentPanelOpen && selectedSessionId === "home") {
      panelHeadingRef.current?.focus();
    }
  }, [drawerOpen, agentPanelOpen, selectedSessionId, showVerification]);

  const detachPtySocket = () => {
    window.clearTimeout(ptyConnectTimer.current);
    wsRef.current?.close();
    wsRef.current = null;
    setPtyConnected(false);
    termRef.current?.write("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l");
    chatConnectionRef.current?.close();
    chatConnectionRef.current = null;
    setChatConnectionState("idle");
    setChatActiveTurn(false);
    setChatQueuedPrompts([]);
  };

  const stopPtySession = async () => {
    const workspace = activeWs;
    const itemId = selectedId;
    const sessionId = liveSessionId;
    detachPtySocket();
    if (workspace && itemId && sessionId) {
      await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/sessions/${encodeURIComponent(sessionId)}/kill?workspace=${encodeURIComponent(workspace)}`,
        { method: "POST" }
      );
      await fetchSessions(workspace, itemId);
    }
  };

  const closeAgentPanel = () => {
    detachPtySocket();
    setSelectedSessionId("home");
    setVerificationVisible(false);
    setAgentPanelExpanded(false);
    setDetailPane("document");
    requestAnimationFrame(() => {
      if (panelTriggerRef.current?.isConnected) panelTriggerRef.current.focus();
      else document.getElementById("work-agent-history")?.focus();
    });
  };

  const showAgentHistory = (scope: AgentScope, filter: "stage" | "all" = "stage") => {
    panelTriggerRef.current = document.activeElement as HTMLElement | null;
    detachPtySocket();
    setVerificationVisible(false);
    setAgentScope(scope);
    setSessionReopenFilter(filter);
    setSessionSearchQuery("");
    setPendingAgentScope(null);
    setSelectedSessionId("home");
    setDetailPane("sessions");
  };

  const connectPtySocket = (params: URLSearchParams, banner?: string, prompt?: string) => {
    detachPtySocket();
    setSessionViewMode("terminal");
    setLiveSessionId(params.get("attach"));
    setVerificationVisible(false);
    setSelectedSessionId("live");
    setDetailPane("sessions");

    ptyConnectTimer.current = window.setTimeout(() => {
      const term = termRef.current;
      if (term) {
        term.reset();
        if (banner) term.writeln(banner);
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const sock = new WebSocket(`${proto}//${window.location.host}/api/pty?${params.toString()}`);
      sock.binaryType = "arraybuffer";
      sock.onopen = () => {
        if (wsRef.current !== sock) return;
        setPtyConnected(true);
        if (prompt) {
          window.setTimeout(() => {
            if (wsRef.current === sock && sock.readyState === WebSocket.OPEN) {
              sock.send(JSON.stringify({ type: "input", data: `${prompt}\r` }));
            }
          }, 450);
        }
        fitRef.current?.fit();
        if (termRef.current) {
          sock.send(JSON.stringify({ type: "resize", cols: termRef.current.cols, rows: termRef.current.rows }));
        }
      };
      sock.onmessage = (ev) => {
        if (wsRef.current !== sock) return;
        if (ev.data instanceof ArrayBuffer) {
          termRef.current?.write(new Uint8Array(ev.data));
        } else {
          try {
            const { session_id } = JSON.parse(ev.data) as { session_id: string };
            const item = params.get("item");
            const workspace = params.get("workspace");
            if (item && workspace && isCurrentItem(workspace, item)) {
              setLiveSessionId(session_id);
              void fetchSessions(workspace, item);
            }
          } catch {
            // ignore malformed control frame
          }
        }
      };
      sock.onclose = () => {
        if (wsRef.current !== sock) return;
        setPtyConnected(false);
        termRef.current?.write("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l");
        const item = params.get("item");
        const workspace = params.get("workspace");
        if (item && workspace === activeWsRef.current && item === selectedIdRef.current) {
          fetchSessions(workspace, item);
        }
      };
      wsRef.current = sock;
      sock.onerror = () => {
        if (wsRef.current === sock) termRef.current?.writeln("\r\n[engineer] Could not connect to the agent session.");
      };
    }, 30);
  };

  const connectChatSocket = (params: URLSearchParams) => {
    const item = params.get("item");
    const workspace = params.get("workspace");
    const sessionId = params.get("attach") ?? params.get("resume_session");
    const preserveTranscript = selectedSessionId === "live" && sessionId !== null && sessionId === liveSessionId;
    detachPtySocket();
    setSessionViewMode("chat");
    setChatCurrentRunner(params.get("runner") ?? "claude");
    setChatBranch(undefined);
    setChatApprovalLevel("ask");
    setChatThinkingLevel(null);
    if (!preserveTranscript) setChatMessages([]);
    setChatPendingApprovals([]);
    setChatCurrentModel(null);
    setChatAvailableModels([]);
    setChatLiveThinking("");
    setChatLiveText("");
    setChatLiveCitations([]);
    setChatActiveTurn(false);
    setChatQueuedPrompts([]);
    setLiveSessionId(sessionId);
    setVerificationVisible(false);
    setSelectedSessionId("live");
    setDetailPane("sessions");

    const isTargetCurrent = () =>
      workspace !== null && item !== null && isCurrentItem(workspace, item);
    let wasActiveTurn = false;
    const handleMessage = (data: any) => {
      switch (data.type) {
        case "snapshot":
          setChatBranch(typeof data.branch === "string" ? data.branch : undefined);
          setLiveSessionId(data.session_id);
          if (typeof data.runner === "string") setChatCurrentRunner(data.runner);
          setChatApprovalLevel(data.approval_level ?? "ask");
          setChatCurrentModel(data.current_model ?? null);
          setChatThinkingLevel(typeof data.current_thinking_level === "string" ? data.current_thinking_level : null);
          setChatAvailableModels(data.available_models ?? []);
          {
            if (typeof data.runner === "string" && Array.isArray(data.available_models)) {
              cacheRunnerModels(data.runner, data.available_models);
            }
          }
          setChatMessages(data.messages ?? []);
          setChatPendingApprovals(data.pending_approvals ?? []);
          setChatQueuedPrompts(Array.isArray(data.queued_prompts) ? (data.queued_prompts as ChatQueuedPrompt[]) : []);
          wasActiveTurn = Boolean(data.active_turn);
          setChatActiveTurn(wasActiveTurn);
          setChatLiveThinking(data.live_thinking ?? "");
          setChatLiveText(data.live_text ?? "");
          setChatLiveCitations(
            Array.isArray(data.live_citations) ? (data.live_citations as ChatCitation[]) : []
          );
          if (item && workspace) void fetchSessions(workspace, item);
          break;
        case "user_message":
          setChatMessages((prev) => [...prev, data.message]);
          setChatLiveThinking("");
          setChatLiveText("");
          setChatLiveCitations([]);
          break;
        case "assistant_delta":
          if (data.kind === "reasoning") {
            setChatLiveThinking((prev) => prev + (data.delta ?? ""));
          } else {
            setChatLiveText((prev) => prev + (data.delta ?? ""));
          }
          break;
        case "citations_updated":
          setChatLiveCitations(
            Array.isArray(data.citations) ? (data.citations as ChatCitation[]) : []
          );
          break;
        case "assistant_message":
          setChatMessages((prev) => [...prev, data.message]);
          setChatLiveThinking("");
          setChatLiveText("");
          setChatLiveCitations((prev) => prev.filter((citation) => citation.citation_marker));
          break;
        case "tool_call":
        case "tool_result":
        case "activity_updated":
          setChatMessages((prev) => reduceActivity(prev, data));
          break;
        case "approval_request":
          setChatPendingApprovals((prev) => [...prev, data.approval]);
          break;
        case "approval_resolved":
          setChatPendingApprovals((prev) => prev.filter((p) => p.request_id !== data.request_id));
          break;
        case "title_updated": {
          const title =
            typeof data.title === "string" && data.title.trim() ? data.title.trim() : null;
          const sid = typeof data.session_id === "string" ? data.session_id : null;
          if (title && sid) {
            setSessions((prev) =>
              prev.map((s) => (s.id === sid ? { ...s, title } : s)),
            );
          }
          break;
        }
        case "models_updated":
          setChatCurrentModel(data.current_model ?? null);
          if (Array.isArray(data.available_models)) {
            setChatAvailableModels(data.available_models);
            const r = params.get("runner");
            if (r) cacheRunnerModels(r, data.available_models);
          }
          break;
        case "queue_updated":
          setChatQueuedPrompts(Array.isArray(data.queued_prompts) ? (data.queued_prompts as ChatQueuedPrompt[]) : []);
          break;
        case "runner_switched":
          if (typeof data.runner === "string") setChatCurrentRunner(data.runner);
          if (data.message) setChatMessages((prev) => [...prev, data.message]);
          setChatPendingApprovals([]);
          setChatActiveTurn(false);
          setChatLiveThinking("");
          setChatLiveText("");
          setChatLiveCitations([]);
          if (item && workspace) void fetchSessions(workspace, item);
          break;
        case "turn_state": {
          const nextActive = Boolean(data.active_turn);
          const turnEnded = wasActiveTurn && !nextActive;
          wasActiveTurn = nextActive;
          setChatActiveTurn(nextActive);
          if (!nextActive) {
            setChatLiveThinking("");
            setChatLiveText("");
            setChatLiveCitations([]);
          }
          if (turnEnded && workspace && item) {
            void fetchItems();
            setReviewRefreshVersion((v) => v + 1);
            if (isTargetCurrent() && drawerOpenRef.current && !rawEditingRef.current) {
              void refreshArtifact(workspace, item, activeFileRef.current);
            }
          }
          break;
        }
        case "error":
          setChatMessages((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              role: "system",
              blocks: [{ type: "text", text: data.message }],
              created_at: "",
            },
          ]);
          break;
      }
    };
    chatConnectionRef.current = connectChat({
      params,
      socketRef: chatWsRef,
      onMessage: handleMessage,
      onStateChange: (state) => {
        setChatConnectionState(state);
        if (state !== "reconnecting" && state !== "disconnected") return;
        setChatActiveTurn(false);
        setChatPendingApprovals([]);
        setChatQueuedPrompts([]);
        setChatLiveThinking("");
        setChatLiveText("");
        setChatLiveCitations([]);
      },
      isSessionClosed: async (id, signal) => {
        if (!workspace || !item) return false;
        const sessions = await fetchSessions(workspace, item, signal);
        return sessions?.some((session) => session.id === id && session.status === "closed") ?? false;
      },
      onSessionClosed: async (id, signal) => {
        if (!workspace || !item) return;
        const res = await fetch(
          `/api/work-items/${encodeURIComponent(item)}/sessions/${encodeURIComponent(id)}/chat?workspace=${encodeURIComponent(workspace)}`,
          { signal },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!signal.aborted && isTargetCurrent()) setChatMessages(data.messages ?? []);
      },
    });
  };

  const startPtySession = (
    scope: AgentScope,
    chosenRunner: string,
    previous?: SessionRecord,
    modeOverride?: SessionMode,
    targetOverride?: { workspace: string; itemId: string },
  ) => {
    const workspace = targetOverride?.workspace ?? selectedItem?.workspace ?? activeWs;
    const itemId = targetOverride?.itemId ?? selectedId;
    if (!workspace || !itemId) return;
    setAgentScope(scope);
    const effectiveMode =
      modeOverride ??
      previous?.mode ??
      (supportsChatMode(chosenRunner) ? preferredMode : "terminal");
    const params = new URLSearchParams({ workspace, runner: chosenRunner, item: itemId });
    if (scope.kind === "ticket") params.set("ticket", scope.file);
    if (scope.kind === "work") params.set("work_scope", "true");
    if (previous) params.set("resume_session", previous.id);
    if (effectiveMode === "chat" && supportsChatMode(chosenRunner)) {
      if (!previous) {
        const agentSetting = agentSettings?.find((a) => a.id === chosenRunner);
        const savedModel = agentSetting?.default_model || getSavedRunnerModel(chosenRunner);
        if (savedModel) params.set("model", savedModel);
        if (agentSetting?.default_thinking_level) {
          params.set("thinking_level", agentSetting.default_thinking_level);
        }
      }
      connectChatSocket(params);
      return;
    }
    connectPtySocket(params, `[engineer] ${previous ? "Resuming" : "Starting"} ${agentLabel(chosenRunner)} for ${itemId}…`);
  };

  const resumeSession = (session: SessionRecord) => {
    const scope: AgentScope = session.ticket
      ? { kind: "ticket", file: session.ticket }
      : session.stage ? { kind: "stage" } : { kind: "work" };
    setRunner(session.runner);
    startPtySession(scope, session.runner, session, session.log_file.endsWith(".chat.jsonl") ? "chat" : session.mode);
  };

  const attachPtySession = (sess: SessionRecord) => {
    const workspace = selectedItem?.workspace ?? activeWs;
    const itemId = selectedId;
    if (!workspace || !itemId) return;
    setRunner(sess.runner);
    setAgentScope(
      sess.ticket
        ? { kind: "ticket", file: sess.ticket }
        : sess.stage
          ? { kind: "stage" }
          : { kind: "work" }
    );
    const params = new URLSearchParams({
      workspace,
      runner: sess.runner,
      item: itemId,
      attach: sess.id,
    });
    if (sess.mode === "chat" || sess.log_file.endsWith(".chat.jsonl")) {
      connectChatSocket(params);
    } else {
      connectPtySocket(params);
    }
  };

  const chooseAgent = async (scope: AgentScope) => {
    panelTriggerRef.current = document.activeElement as HTMLElement | null;
    setSessionReopenFilter("stage");
    setSessionSearchQuery("");
    agentLookupAbortRef.current?.abort();
    const lookupId = ++agentLookupRef.current;
    const workspace = selectedItem?.workspace ?? activeWs;
    const itemId = selectedId;
    const item = selectedItem;
    if (workspace && itemId && item) {
      const controller = new AbortController();
      agentLookupAbortRef.current = controller;
      const fresh = await fetchSessions(workspace, itemId, controller.signal);
      if (
        controller.signal.aborted ||
        lookupId !== agentLookupRef.current ||
        !drawerOpenRef.current ||
        !isCurrentItem(workspace, itemId)
      ) {
        return;
      }
      const list = fresh ?? sessions;
      const matchesScope = (session: SessionRecord) => {
        if (scope.kind === "work") return !session.stage;
        if (scope.kind === "stage") {
          return session.stage === item.stage && !session.ticket;
        }
        const matchingTask = ticketCards.find(
          (ticket) =>
            (ticket.workspace ?? "") === workspace &&
            ticket.parent_id === item.id &&
            ticket.file === scope.file
        );
        return session.ticket === scope.file || (matchingTask ? session.ticket === matchingTask.id : false);
      };
      const latest = list.find((session) => !session.archived && matchesScope(session));
      if (latest?.empty) {
        setPendingAgentScope(null);
        const latestMode: SessionMode =
          latest.mode ?? (latest.log_file.endsWith(".chat.jsonl") ? "chat" : "terminal");
        if (selectedSessionIdRef.current === "live" && liveSessionId === latest.id) {
          setDetailPane("sessions");
        } else {
          setRunner(latest.runner);
          startPtySession(scope, latest.runner, latest, latestMode, { workspace, itemId });
        }
        return;
      }
    }
    setPendingAgentScope(scope);
  };

  const inspectPastSession = async (sess: SessionRecord) => {
    const workspace = selectedItem?.workspace ?? activeWs;
    const itemId = selectedId;
    if (!workspace || !itemId) return;
    sessionInspectAbortRef.current?.abort();
    const requestId = ++sessionInspectRequestRef.current;
    const controller = new AbortController();
    sessionInspectAbortRef.current = controller;
    const isCurrent = () =>
      !controller.signal.aborted &&
      requestId === sessionInspectRequestRef.current &&
      isCurrentItem(workspace, itemId) &&
      selectedSessionIdRef.current === sess.id;
    detachPtySocket();
    setSessionLog("");
    setChatMessages([]);
    setChatPendingApprovals([]);
    setChatQueuedPrompts([]);
    setSelectedSessionId(sess.id);
    selectedSessionIdRef.current = sess.id;
    setDetailPane("sessions");
    const isChat = sess.mode === "chat" || sess.log_file.endsWith(".chat.jsonl");
    try {
      if (isChat) {
        setSessionViewMode("chat");
        const res = await fetch(
          `/api/work-items/${encodeURIComponent(itemId)}/sessions/${encodeURIComponent(sess.id)}/chat?workspace=${encodeURIComponent(workspace)}`,
          { signal: controller.signal },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (isCurrent()) setChatMessages(data.messages ?? []);
        return;
      }
      setSessionViewMode("terminal");
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/sessions/${encodeURIComponent(sess.id)}/log?workspace=${encodeURIComponent(workspace)}`,
        { signal: controller.signal },
      );
      if (!res.ok) return;
      const data = await res.json();
      if (isCurrent()) setSessionLog(data.log || "(empty session log)");
    } catch {
      // Ignore aborted or failed session history reads.
    }
  };

  const workTickets =
    workTab === "tasks" && selectedRef
      ? ticketCards.filter(
          (ticket) =>
            ticket.parent_id === selectedRef.itemId &&
            (ticket.workspace ?? "") === selectedRef.workspace
        )
      : [];
  const selectedTask = workTickets.find((ticket) => ticket.file === selectedTicketFile);
  const taskAction = selectedTask && !selectedItem?.archived ? ({
    ready: { label: "Start Dev", status: "in_progress" },
    in_progress: { label: "Send to Verification", status: "verification" },
    verification: { label: "Approve Task", status: "done" },
    done: null,
  } satisfies Record<TicketStatus, { label: string; status: TicketStatus } | null>)[selectedTask.status] : null;

  const stageRank = (stage: Stage): number => STAGES.indexOf(stage);

  const tabForStage = (stage: Stage): WorkTab => {
    if (stage === "triage" || stage === "brief") return "brief";
    if (stage === "spec") return "spec";
    if (stage === "design") return "design";
    if (stage === "tickets" || stage === "dev") return "tasks";
    if (stage === "verification") return "verify";
    return "overview";
  };

  const fileForTab = (tab: WorkTab, item: WorkItemSummary, ticketFile?: string | null): string => {
    if (tab === "overview") return "README.md";
    if (tab === "inquiry") return "inquiry.md";
    if (tab === "brief") return "brief.md";
    if (tab === "spec") return "spec.md";
    if (tab === "design") return "design.md";
    if (tab === "verify") return "verification-report.md";
    const t = ticketFile ?? (item.active_ticket && item.tickets.includes(item.active_ticket) ? item.active_ticket : item.tickets[0]);
    return t ? `tickets/${t}` : "README.md";
  };

  const selectWorkTab = (tab: WorkTab, itemOverride?: WorkItemSummary, ticketOverride?: string | null) => {
    const item = itemOverride ?? selectedItem;
    if (!item) return;
    const targetWs = item.workspace ?? activeWs;
    setWorkTab(tab);
    setStageVisit((v) => v + 1);
    setArtifactMode("hybrid");
    setRawEditing(false);
    setDocSearchQuery("");
    setParityWarnings([]);
    if (tab === "tasks") {
      setSelectedTicketFile(ticketOverride ?? null);
      if (ticketOverride) {
        void loadArtifact(targetWs, item.id, `tickets/${ticketOverride}`);
      }
    } else {
      setSelectedTicketFile(null);
      void loadArtifact(targetWs, item.id, fileForTab(tab, item, ticketOverride));
    }
  };

  const isTabSkipped = (item: WorkItemSummary, tab: WorkTab): boolean => {
    const r = stageRank(item.stage);
    if (tab === "spec") return r >= stageRank("tickets") && !item.artifacts.includes("spec.md");
    if (tab === "design") return r >= stageRank("tickets") && !item.artifacts.includes("design.md");
    return false;
  };

  const isTabDisabled = (item: WorkItemSummary, tab: WorkTab): boolean => {
    const r = stageRank(item.stage);
    if (tab === "overview" || tab === "inquiry" || tab === "brief") return false;
    if (tab === "spec") return (r < stageRank("spec") && !item.artifacts.includes("spec.md")) || isTabSkipped(item, "spec");
    if (tab === "design") return (r < stageRank("design") && !item.artifacts.includes("design.md")) || isTabSkipped(item, "design");
    if (tab === "tasks") return r < stageRank("tickets") && item.tickets.length === 0;
    if (tab === "verify") return r < stageRank("dev") && !item.artifacts.includes("verification-report.md");
    return false;
  };

  const isTabCompleted = (item: WorkItemSummary, tab: WorkTab): boolean => {
    const r = stageRank(item.stage);
    if (tab === "overview" || tab === "inquiry") return true;
    if (tab === "brief") return r > stageRank("brief") || (item.stage === "brief" && item.gate === "passed");
    if (tab === "spec") return r > stageRank("spec") && item.artifacts.includes("spec.md");
    if (tab === "design") return r > stageRank("design") && item.artifacts.includes("design.md");
    if (tab === "tasks") return r > stageRank("tickets");
    if (tab === "verify") return r > stageRank("verification");
    return false;
  };

  const evidenceFiles = useMemo(
    () => (selectedItem?.artifacts ?? []).filter((file) => file.startsWith("evidence/")),
    [selectedItem]
  );

  const extraArtifactFiles = useMemo(() => {
    const standard = new Set([
      "README.md",
      "inquiry.md",
      "brief.md",
      "spec.md",
      "design.md",
      "rewind-request.md",
      "verification-report.md",
    ]);
    return (selectedItem?.artifacts ?? []).filter(
      (file) => !file.startsWith("evidence/") && !standard.has(file)
    );
  }, [selectedItem]);

  const openEvidenceFile = useCallback(
    (file: string) => {
      if (!selectedItem) return;
      const targetWs = selectedItem.workspace ?? activeWs;
      setWorkTab("brief");
      setStageVisit((v) => v + 1);
      setArtifactMode(/\.md$/i.test(file) ? "hybrid" : "raw");
      setRawEditing(false);
      void loadArtifact(targetWs, selectedItem.id, file);
    },
    [activeWs, selectedItem, loadArtifact]
  );

  const openCard = (item: WorkItemSummary) => {
    const targetWs = item.workspace ?? primaryWs;
    if (
      selectedRef?.workspace !== targetWs ||
      selectedRef?.itemId !== item.id ||
      selectedTicketFile !== null
    ) {
      agentLookupAbortRef.current?.abort();
      sessionInspectAbortRef.current?.abort();
      detachPtySocket();
      setSessions([]);
      setManifest(null);
    }
    const nextRef = { workspace: targetWs, itemId: item.id };
    selectedRefRef.current = nextRef;
    selectedIdRef.current = item.id;
    activeWsRef.current = targetWs;
    drawerOpenRef.current = true;
    selectedDraftRef.current = Boolean(item.draft);
    setSelectedRef(nextRef);
    setSelectedTicketFile(null);
    setSelectedSessionId("home");
    selectedSessionIdRef.current = "home";
    setSessionReopenFilter("stage");
    setSessionSearchQuery("");
    setPendingAgentScope(null);
    setAgentScope({ kind: "stage" });
    setVerificationVisible(false);
    setDetailPane("document");
    setDrawerOpen(true);
    if (item.draft || item.github_linked) setStatusMsg("");
    selectWorkTab(item.draft ? "inquiry" : tabForStage(item.stage), { ...item, workspace: targetWs }, null);
    if (!item.draft) void fetchSessions(targetWs, item.id);
  };

  const openTicketCard = (ticket: TicketCard) => {
    const targetWs = ticket.workspace ?? primaryWs;
    if (
      selectedRef?.workspace !== targetWs ||
      selectedRef?.itemId !== ticket.parent_id ||
      selectedTicketFile !== ticket.file
    ) {
      agentLookupAbortRef.current?.abort();
      sessionInspectAbortRef.current?.abort();
      detachPtySocket();
      setSessions([]);
      setManifest(null);
    }
    const nextRef = { workspace: targetWs, itemId: ticket.parent_id };
    selectedRefRef.current = nextRef;
    selectedIdRef.current = ticket.parent_id;
    activeWsRef.current = targetWs;
    drawerOpenRef.current = true;
    selectedDraftRef.current = false;
    setSelectedRef(nextRef);
    setSelectedTicketFile(ticket.file);
    setSelectedSessionId("home");
    selectedSessionIdRef.current = "home";
    setSessionReopenFilter("stage");
    setSessionSearchQuery("");
    setPendingAgentScope(null);
    setAgentScope({ kind: "stage" });
    setVerificationVisible(false);
    setDetailPane("document");
    setDrawerOpen(true);
    const parent = items.find(
      (i) => i.id === ticket.parent_id && (i.workspace ?? "") === targetWs,
    );
    if (parent) {
      selectWorkTab("tasks", { ...parent, workspace: targetWs }, ticket.file);
    } else {
      setWorkTab("tasks");
      setStageVisit((v) => v + 1);
      void loadArtifact(targetWs, ticket.parent_id, `tickets/${ticket.file}`);
    }
    void fetchSessions(targetWs, ticket.parent_id);
  };

  const transitionTicketStatus = async (ticketFile: string, status: TicketStatus) => {
    if (!selectedItem) return;
    const workspace = selectedItem.workspace ?? activeWs;
    const itemId = selectedItem.id;
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/status?workspace=${encodeURIComponent(workspace)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (isCurrentItem(workspace, itemId)) {
      setStatusMsg(res.ok ? data.message ?? "Updated task" : data.error ?? "Failed");
    }
    await fetchItems();
    await refreshArtifact(workspace, itemId, `tickets/${ticketFile}`);
  };

  const updateTicketMeta = async (
    ticketFile: string,
    patch: {
      priority?: TicketPriority;
      severity?: TicketSeverity;
      order?: number;
      auto_work?: boolean;
      depends_on?: string[];
      agent_config?: TaskAgentConfig;
    }
  ) => {
    if (!selectedItem) return;
    const workspace = selectedItem.workspace ?? activeWs;
    const itemId = selectedItem.id;
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/meta?workspace=${encodeURIComponent(workspace)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (isCurrentItem(workspace, itemId)) {
        setStatusMsg(data.error ?? "Failed to update task metadata");
      }
      return;
    }
    await fetchItems();
  };

  const toggleSequence = async (itemId: string, active: boolean, workspaceOverride?: string) => {
    const workspace = workspaceOverride ?? selectedItem?.workspace ?? activeWs;
    const action = active ? "pause" : "start";
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/execution/${action}?workspace=${encodeURIComponent(workspace)}`,
      { method: "POST" }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (isCurrentItem(workspace, itemId)) setStatusMsg(data.error ?? `Failed to ${action} sequence`);
    } else if (isCurrentItem(workspace, itemId)) {
      setStatusMsg(active ? "Sequence paused" : "Sequence started");
    }
    await fetchItems();
  };

  const resumeInterruptedTask = async (itemId: string, ticketFile: string, workspaceOverride?: string) => {
    const workspace = workspaceOverride ?? selectedItem?.workspace ?? activeWs;
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/resume?workspace=${encodeURIComponent(workspace)}`,
      { method: "POST" }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (isCurrentItem(workspace, itemId)) setStatusMsg(data.error ?? "Failed to resume task");
    }
    await fetchItems();
  };

  const submitFailVerification = async (itemId: string, ticketFile: string, workspaceOverride?: string) => {
    if (!verifyFailReason.trim() || verifyFailBusy) return;
    const workspace = workspaceOverride ?? selectedItem?.workspace ?? activeWs;
    setVerifyFailBusy(true);
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/fail-verification?workspace=${encodeURIComponent(workspace)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: verifyFailReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (isCurrentItem(workspace, itemId)) {
        if (!res.ok) {
          setStatusMsg(data.error ?? "Failed to mark verification failed");
        } else {
          setStatusMsg("Verification failed — sent back to In Progress for re-implementation");
          setVerifyFailOpen(false);
          setVerifyFailReason("");
        }
      }
      await fetchItems();
    } finally {
      setVerifyFailBusy(false);
    }
  };

  const submitRewindRequest = async (itemId: string, workspaceOverride?: string) => {
    if (!verifyFailReason.trim() || verifyFailBusy) return;
    const workspace = workspaceOverride ?? selectedItem?.workspace ?? activeWs;
    setVerifyFailBusy(true);
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/rewind?workspace=${encodeURIComponent(workspace)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_stage: verifyRewindStage, reason: verifyFailReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (isCurrentItem(workspace, itemId)) {
        if (!res.ok) {
          setStatusMsg(data.error ?? "Failed to request rewind");
        } else {
          setStatusMsg(data.message ?? `Rewind requested -> ${verifyRewindStage}`);
          setVerifyFailOpen(false);
          setVerifyFailReason("");
        }
      }
      await fetchItems();
    } finally {
      setVerifyFailBusy(false);
    }
  };

  const closeWorkspaceDrawer = () => {
    artifactTarget.current = "";
    agentLookupAbortRef.current?.abort();
    sessionInspectAbortRef.current?.abort();
    setPendingAgentScope(null);
    detachPtySocket();
    setLiveSessionId(null);
    setAgentPanelExpanded(false);
    setChatRightPanelOpen(false);
    setChatRightTabs([]);
    setChatActiveRightTabId(null);
    setDrawerOpen(false);
  };

  const moveDraftToPlanning = async () => {
    if (!selectedItem?.draft || movingDraft) return;
    const workspace = selectedItem.workspace ?? activeWs;
    const itemId = selectedItem.id;
    setMovingDraft(true);
    setStatusMsg("");
    try {
      const response = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/plan?workspace=${encodeURIComponent(workspace)}`,
        { method: "POST" },
      );
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error || "Could not move the draft to Planning.");
      }
      if (isCurrentItem(workspace, itemId)) {
        closeWorkspaceDrawer();
        setActiveIntakeCol("planning");
        requestAnimationFrame(() => document.getElementById("board-column-planning")?.focus());
      }
      await fetchItems();
    } catch (error) {
      if (isCurrentItem(workspace, itemId)) {
        setStatusMsg(error instanceof Error ? error.message : "Could not reach Engineer.");
      }
    } finally {
      setMovingDraft(false);
    }
  };

  const refreshGithubIssue = async () => {
    if (!selectedItem?.github_linked || githubIssueRefreshing || rawEditingRef.current) return;
    const workspace = activeWs;
    const itemId = selectedItem.id;
    const isCurrent = () => activeWsRef.current === workspace && selectedIdRef.current === itemId && drawerOpenRef.current;
    setGithubIssueRefreshing(true);
    setStatusMsg("Checking GitHub…");
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace)}/work-items/${encodeURIComponent(itemId)}/github/refresh`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) {
        throw new Error(result?.error ?? "Could not refresh this GitHub issue.");
      }
      await fetchItems();
      if (isCurrent()) {
        await refreshArtifact(workspace, itemId, activeFileRef.current);
        if (isCurrent()) setStatusMsg(result.updated ? "Updated from GitHub." : "Already up to date.");
      }
    } catch (error) {
      if (isCurrent()) setStatusMsg(error instanceof Error ? error.message : "Could not refresh this GitHub issue.");
    } finally {
      setGithubIssueRefreshing(false);
    }
  };

  const flashSaved = (msg: string) => {
    setStatusMsg(msg);
    setSavedFlash(msg);
    setTimeout(() => setSavedFlash(""), 2500);
  };

  const saveArtifact = async () => {
    if (!selectedItem || activeFile === "README.md") return;
    const workspace = selectedItem.workspace ?? activeWs;
    const itemId = selectedItem.id;
    const file = activeFile;
    const targetKey = JSON.stringify([workspace, itemId, file]);
    const isSameTarget = () =>
      artifactTarget.current === targetKey &&
      isCurrentItem(workspace, itemId) &&
      activeFileRef.current === file &&
      drawerOpenRef.current;
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/artifact?workspace=${encodeURIComponent(workspace)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file, content: fileContent }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const itemsRefresh = fetchItems();
      setReviewRefreshVersion((v) => v + 1);
      if (isSameTarget()) {
        setRawEditing(false);
        rawEditingRef.current = false;
        setParityWarnings(Array.isArray(data.parity_warnings) ? data.parity_warnings : []);
        flashSaved(`Saved ${file}`);
        await itemsRefresh;
        if (isSameTarget()) {
          await loadArtifact(workspace, itemId, file);
        }
      } else {
        await itemsRefresh;
      }
    } else if (isSameTarget()) {
      flashSaved(`Failed to save ${file}`);
    }
  };

  const runItemAction = async (
    itemId: string,
    endpoint: string,
    body?: object,
    reloadFile?: string,
    workspaceOverride?: string,
  ) => {
    const workspace = workspaceOverride ?? selectedItem?.workspace ?? activeWs;
    const res = await fetch(
      `/api/work-items/${encodeURIComponent(itemId)}/${endpoint}?workspace=${encodeURIComponent(workspace)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }
    );
    const data = await res.json().catch(() => ({}));
    const sameItem = isCurrentItem(workspace, itemId);
    if (sameItem || workspaceOverride) {
      setStatusMsg(res.ok ? data.message ?? "Done" : data.error ?? "Action failed");
    }
    const targetItem = items.find(
      (item) => item.id === itemId && (item.workspace ?? "") === workspace,
    );
    const advanced = res.ok && (endpoint === "advance" || endpoint === "approve-advance" || endpoint === "bypass");
    if (advanced) {
      if (sameItem) {
        const session = sessions.find((s) => s.id === liveSessionId);
        if (session?.stage && !session.ticket && session.stage === targetItem?.stage) {
          await stopPtySession();
          closeAgentPanel();
        }
      }
      if (targetItem?.stage === "tickets" && endpoint === "approve-advance") {
        await fetch(
          `/api/work-items/${encodeURIComponent(itemId)}/execution/start?workspace=${encodeURIComponent(workspace)}`,
          { method: "POST" }
        );
      }
      if (targetItem?.stage === "verification") setActiveExecCol("delivery");
    }
    const nextItems = await fetchItems();
    setReviewRefreshVersion((v) => v + 1);
    if (!isCurrentItem(workspace, itemId)) return;
    await fetchManifest(workspace, itemId);
    const updatedItem = advanced
      ? nextItems?.find((item) => item.id === itemId && (item.workspace ?? "") === workspace)
      : undefined;
    if (updatedItem && isCurrentItem(workspace, itemId)) {
      selectWorkTab(tabForStage(updatedItem.stage), updatedItem, null);
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[aria-label="Work stages"] [role="tab"][aria-selected="true"]')?.focus();
      });
    } else if (reloadFile && isCurrentItem(workspace, itemId)) {
      await loadArtifact(workspace, itemId, reloadFile);
    }
  };

  const showVerificationOutput = () => {
    panelTriggerRef.current = document.activeElement as HTMLElement | null;
    setVerificationVisible(true);
    setDetailPane("sessions");
  };

  const startVerification = async () => {
    if (!selectedItem || selectedItem.archived || verificationRunning.current) return;
    const itemId = selectedItem.id;
    const workspace = selectedItem.workspace ?? activeWs;
    verificationRunning.current = true;
    setVerificationRun({ workspace, itemId, output: "", status: "running", message: "Layer 1 running…" });
    showVerificationOutput();
    try {
      await streamVerification(workspace, itemId, (event) => {
        setVerificationRun((run) => {
          if (!run) return run;
          if (event.type === "output") {
            return { ...run, output: (run.output + event.text).slice(-120_000) };
          }
          if (event.type === "error") return { ...run, status: "error", message: event.message };
          if (event.skipped) return { ...run, status: "skipped", message: "Skipped · no verification command configured" };
          const exit = event.exitCode === null ? "" : ` · exit ${event.exitCode}`;
          return {
            ...run,
            status: event.passed ? "passed" : "failed",
            message: `${event.passed ? "Passed" : "Failed"}${exit}`,
          };
        });
        if (event.type === "finished") void refreshArtifact(workspace, itemId, "verification-report.md");
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Verification output is unavailable.";
      setVerificationRun((run) => run && { ...run, status: "error", message });
    } finally {
      verificationRunning.current = false;
    }
  };

  const triggerAction = async (endpoint: string, body?: object) => {
    if (!selectedItem) return;
    await runItemAction(selectedItem.id, endpoint, body, activeFile, selectedItem.workspace ?? activeWs);
  };

  const reviewItems = items.filter(
    (i) => !i.draft && !i.archived && !isClosedGitHubIssue(i) && (i.gate === "awaiting_approval" || i.gate === "rewind_required")
  );

  const activeReviewItem =
    (selectedRef
      ? reviewItems.find(
          (item) => item.id === selectedRef.itemId && (item.workspace ?? "") === selectedRef.workspace,
        )
      : null) ??
    reviewItems[0] ??
    null;
  const reviewItemId = activeReviewItem?.id;
  const reviewWs = activeReviewItem?.workspace ?? primaryWs;
  const reviewFile = activeReviewItem ? fileForTab(tabForStage(activeReviewItem.stage), activeReviewItem) : null;
  const reviewKey = JSON.stringify([reviewWs, reviewItemId, reviewFile]);
  const reviewPreview = reviewArtifact?.key === reviewKey ? reviewArtifact : null;
  const canApproveReview = activeReviewItem?.gate === "awaiting_approval" &&
    (activeReviewItem.stage === "tickets" || activeReviewItem.stage === "dev"
      ? activeReviewItem.tickets.length > 0
      : Boolean(reviewPreview?.content?.trim()));

  useEffect(() => {
    if (activeSection !== "board" || activeView !== "review" || !reviewItemId || !reviewFile || !reviewWs) return;
    const request = new AbortController();
    const query = new URLSearchParams({ workspace: reviewWs, file: reviewFile });
    void fetch(`/api/work-items/${encodeURIComponent(reviewItemId)}/artifact?${query}`, { signal: request.signal })
      .then(async (response) => {
        if (request.signal.aborted) return;
        if (response.ok) {
          const payload = await response.json();
          if (!request.signal.aborted) {
            setReviewArtifact({ key: reviewKey, status: "loaded", content: (payload.content ?? "") as string });
          }
          return;
        }
        if (response.status === 404) {
          setReviewArtifact({ key: reviewKey, status: "missing", content: null });
          return;
        }
        const payload = await response.json().catch(() => null);
        const error = (payload?.error as string) || `Could not load ${reviewFile} (HTTP ${response.status}).`;
        setReviewArtifact((prev) => ({
          key: reviewKey,
          status: "error",
          content: prev?.key === reviewKey ? prev.content : null,
          error,
        }));
      })
      .catch(() => {
        if (request.signal.aborted) return;
        setReviewArtifact((prev) => ({
          key: reviewKey,
          status: "error",
          content: prev?.key === reviewKey ? prev.content : null,
          error: `Could not load ${reviewFile}.`,
        }));
      });
    return () => request.abort();
  }, [activeSection, activeView, reviewWs, reviewFile, reviewItemId, reviewKey, reviewRefreshVersion]);

  const currentStage = selectedItem?.stage;
  const runningStageSessions = sessions.filter(
    (session) =>
      !session.archived &&
      session.stage === currentStage &&
      !session.ticket &&
      session.status === "running"
  );

  const activeStageSession = runningStageSessions[0];
  const runningTicketSessions = selectedTicketFile
    ? sessions.filter(
        (session) =>
          !session.archived &&
          session.status === "running" &&
          (session.ticket === selectedTicketFile ||
            (selectedTask ? session.ticket === selectedTask.id : false) ||
            (selectedTask?.session_id ? session.id === selectedTask.session_id : false))
      )
    : [];
  const activeTicketSession = runningTicketSessions[0];
  // A connected session can be idle while the user decides whether to generate.
  const generatingStage = chatActiveTurn && runningStageSessions.some((session) => session.id === liveSessionId);

  useEffect(() => {
    if (!drawerOpen || !selectedItem || selectedDraft || selectedItem.archived) return;
    const isTicketView = Boolean(selectedTicketFile);
    if (!isTicketView && tabForStage(selectedItem.stage) !== workTab) return;
    const visitKey = `${stageVisit}:${selectedTicketFile ?? ""}`;
    if (stageAutoOpenKeyRef.current === visitKey) return;
    const activeSession = isTicketView ? activeTicketSession : activeStageSession;
    if (!activeSession) return;
    stageAutoOpenKeyRef.current = visitKey;
    if (selectedSessionId === "live" && (!liveSessionId || liveSessionId === activeSession.id)) {
      return;
    }
    attachPtySession(activeSession);
  }, [
    drawerOpen,
    selectedItem,
    selectedDraft,
    workTab,
    selectedTicketFile,
    activeTicketSession,
    activeStageSession,
    stageVisit,
    selectedSessionId,
    liveSessionId,
  ]);

  const changeNewModal = (open: boolean) => {
    if (open && workspaces.length === 0) return;
    if (!open && creating) return;
    if (!open) {
      for (const f of pendingNewFiles) {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      }
      setPendingNewFiles([]);
    }
    setCreateAttempted(false);
    setCreateError("");
    setNewModalOpen(open);
  };

  const createNewItem = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;
    setCreateAttempted(true);
    setCreateError("");
    const id = newId.trim();
    const title = newTitle.trim();
    if (!id || !title) {
      (!id ? newIdRef : newTitleRef).current?.focus();
      return;
    }
    const targetWs = newWorkspace || activeWs || primaryWs;
    if (!targetWs) {
      setCreateError("Add a workspace before creating a work item.");
      return;
    }
    setCreating(true);
    try {
      const res = await fetch(`/api/work-items?workspace=${encodeURIComponent(targetWs)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          title,
          type: newKind,
          draft: newDraft,
          tags: normalizeTags(newTags),
          description: newDescription.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const failure = await res.json().catch(() => null);
        setCreateError(failure?.error || "Could not create the work item. Try again.");
        return;
      }
      if (pendingNewFiles.length > 0) {
        for (const pending of pendingNewFiles) {
          await uploadWorkItemAttachment(targetWs, id, pending.file);
        }
        for (const pending of pendingNewFiles) {
          if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
        }
        setPendingNewFiles([]);
      }
      setNewModalOpen(false);
      setNewId("");
      setNewTitle("");
      setNewDescription("");
      setActiveIntakeCol(newDraft ? "draft" : "planning");
      setNewDraft(false);
      setNewTags([]);
      await fetchItems();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not reach Engineer. Try again.");
    } finally {
      setCreating(false);
    }
  };

  const stageBadgeLabel = (stage: Stage): string => {
    const map: Record<Stage, string> = {
      triage: "Triaging",
      brief: "Briefing",
      spec: "Specifying",
      design: "Designing",
      tickets: "Breaking Down",
      dev: "Developing",
      verification: "Verifying",
      delivery: "Delivered",
    };
    return map[stage];
  };

  const stageGuidance = (stage: Stage): string => {
    const map: Record<Stage, string> = {
      triage: "Assess the issue, produce the brief, and decide whether to fast-track past Spec & Design.",
      brief: "Lock the goal, in/out scope, and success measurements from the inquiry.",
      spec: "Define behavioral rules, functional requirements, and acceptance scenarios.",
      design: "Map the technical architecture, data flow, and edge cases.",
      tickets: "Break the design down into focused, implementable tasks.",
      dev: "Implement the selected task inside its target repository.",
      verification: "Validate implementation against spec rules and Layer 1 checks.",
      delivery: "Work item delivered — review archived artifacts or session transcripts.",
    };
    return map[stage];
  };

  const stageSuggestions = (stage: Stage): AgentChatSuggestion[] => {
    if (stage === "triage" || stage === "brief") {
      return [{ label: "Generate brief", prompt: "Generate the brief for this work item." }];
    }
    if (stage === "spec") {
      return [{ label: "Generate specification", prompt: "Generate the specification for this work item." }];
    }
    if (stage === "design") {
      return [{ label: "Generate design", prompt: "Generate the design for this work item." }];
    }
    if (stage === "tickets") {
      return [{ label: "Generate tasks", prompt: "Generate the tasks for this work item." }];
    }
    if (stage === "verification") {
      return [{ label: "Verify implementation", prompt: "Verify the implementation for this work item." }];
    }
    return [];
  };

  const canOpenStageSessions = currentStage && !selectedDraft && !selectedItem.archived &&
    currentStage !== "dev" && currentStage !== "delivery" && tabForStage(currentStage) === workTab;
  const showStageSessionsInToolbar = canOpenStageSessions &&
    (currentStage === "tickets" ? workTickets.length > 0 : !artifactLoading && Boolean(fileContent.trim()));

  const stageArtifactGenerating = Boolean(
    canOpenStageSessions && generatingStage && (workTab === "tasks" || !artifactLoading),
  );
  const stageRevealKey = `${selectedItem?.workspace ?? activeWs}:${selectedItem?.id ?? ""}:${workTab}:${activeFile}`;

  const renderStageEmptyState = (title: string) => {
    if (artifactLoading) return <p role="status" className="text-body-regular text-text-secondary">Loading artifact…</p>;
    if (artifactStatus === "error" && !fileContent.trim()) {
      return (
        <p role="alert" className="px-4 py-8 text-center text-body-regular text-text-error-primary">
          {artifactError || "Could not load stage artifact."}
        </p>
      );
    }
    return (
      <div className="stage-enter mx-auto flex max-w-xl flex-col items-center gap-4 px-4 py-12 text-center">
        <div className="flex flex-col items-center gap-2">
          <RiTerminalBoxLine aria-hidden="true" className="size-7 text-foreground-icon-secondary" />
          <h3 className="text-title-3-semibold text-text-primary">{title}</h3>
          {canOpenStageSessions && <p className="text-body-regular text-text-secondary">{stageGuidance(currentStage)}</p>}
        </div>
        {canOpenStageSessions && (
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" size="medium" onClick={() => chooseAgent({ kind: "stage" })}>
              Start agent session
            </Button>
            <Button variant="secondary" size="medium" leadingIcon={RiHistoryLine}
              onClick={() => showAgentHistory({ kind: "stage" })}
            >
              Session history
            </Button>
          </div>
        )}
      </div>
    );
  };

  const openMountedFile = (fullPath: string) => {
    if (!selectedItem) return;
    closeAgentPanel();
    const base = fullPath.split("/").pop() ?? "";
    if (fullPath.includes("/tickets/")) {
      setSelectedTicketFile(base);
      selectWorkTab("tasks", selectedItem, base);
    } else if (base === "README.md") {
      selectWorkTab("overview");
    } else if (base === "inquiry.md") {
      selectWorkTab("inquiry");
    } else if (base === "brief.md") {
      selectWorkTab("brief");
    } else if (base === "spec.md") {
      selectWorkTab("spec");
    } else if (base === "design.md") {
      selectWorkTab("design");
    } else if (base === "verification-report.md") {
      selectWorkTab("verify");
    }
  };

  const openChatFilePreviewTab = useCallback(
    (citation: LocalFileCitation) => {
      if (!activeWs) return;
      const cleanPath = cleanCitationPath(citation.ref);
      const filename = cleanPath.split("/").filter(Boolean).pop() || cleanPath;
      const tabId = `file:${cleanPath}`;
      setChatRightTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            line: citation.line,
            endLine: citation.endLine,
            title: filename,
          };
          return next;
        }
        return [
          ...prev,
          {
            id: tabId,
            kind: "file",
            title: filename,
            workspace: activeWs,
            fileRef: citation.ref,
            line: citation.line,
            endLine: citation.endLine,
          },
        ];
      });
      setChatActiveRightTabId(tabId);
      setChatRightPanelOpen(true);
    },
    [activeWs],
  );

  const openChatCitationTab = useCallback(
    (citation: ChatCitation) => {
      if (!activeWs) return;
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
      setChatRightTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            title,
            line,
            endLine,
            resourceId,
            ...(cleanPath ? { fileRef: cleanPath } : {}),
          };
          return next;
        }
        return [
          ...prev,
          {
            id: tabId,
            kind: "file",
            title,
            workspace: activeWs,
            fileRef: cleanPath || undefined,
            line,
            endLine,
            resourceId,
          },
        ];
      });
      setChatActiveRightTabId(tabId);
      setChatRightPanelOpen(true);
    },
    [activeWs],
  );

  const closeChatRightTab = (tabId: string) => {
    const remaining = chatRightTabs.filter((tab) => tab.id !== tabId);
    setChatRightTabs(remaining);
    setChatActiveRightTabId((prev) =>
      prev === tabId ? (remaining.length > 0 ? remaining[remaining.length - 1].id : null) : prev,
    );
    if (remaining.length === 0) setChatRightPanelOpen(false);
  };

  const renderTicketStateBadge = (t: TicketCard, siblings: TicketCard[], options?: { compact?: boolean }) => {
    const unmetDeps = (t.depends_on ?? []).filter((depId) => {
      const dep = siblings.find((c) => c.id === depId);
      return dep ? dep.exec_state !== "merged" && dep.status !== "verification" && dep.status !== "done" : false;
    });
    if (t.exec_state === "running") {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-50 px-2 py-0.5 text-caption-1-medium text-accent-600">
          <span aria-hidden className="inline-block size-2 animate-spin rounded-full border-2 border-accent-500 border-t-transparent" />
          Running
        </span>
      );
    }
    if (t.exec_state === "queued") {
      return (
        <span className="rounded-full bg-background-secondary-default border border-separator-border px-2 py-0.5 text-caption-1-medium text-text-secondary">
          {unmetDeps.length > 0 ? `Waiting on ${unmetDeps[0]}` : "Queued"}
        </span>
      );
    }
    if (t.exec_state === "awaiting_review" || t.exec_state === "needs_commit") {
      return (
        <span className="rounded-full bg-status-yellow-background px-2 py-0.5 text-caption-1-medium text-status-yellow-text">
          {t.exec_state === "needs_commit" ? "Needs Commit" : "Ready for Review"}
          {t.diff_stats ? ` (+${t.diff_stats.additions} -${t.diff_stats.deletions})` : ""}
        </span>
      );
    }
    if (t.exec_state === "conflict") {
      return (
        <span className="rounded-full bg-notification-error-background px-2 py-0.5 text-caption-1-medium text-notification-error-foreground">
          Merge Conflict
        </span>
      );
    }
    if (t.exec_state === "interrupted" || t.exec_state === "failed") {
      return (
        <span className="rounded-full bg-notification-error-background px-2 py-0.5 text-caption-1-medium text-notification-error-foreground">
          {t.exec_state === "interrupted" ? "Interrupted" : "Failed"}
        </span>
      );
    }
    if (options?.compact) {
      if (t.board_stage === "verification") {
        return (
          <span className="rounded-md bg-status-yellow-background px-2 py-0.5 text-caption-1-medium text-status-yellow-text">
            In Review
          </span>
        );
      }
      return null;
    }
    return (
      <span className="rounded-full bg-background-primary-default border border-separator-border px-2 py-0.5 text-caption-1-medium font-mono text-text-secondary">
        {t.status.replaceAll("_", " ")}
      </span>
    );
  };

  const gateBadgeInfo = (gate: string): { label: string; tone: "warn" } | null => {
    if (gate === "awaiting_approval") return { label: "Needs Human", tone: "warn" };
    if (gate === "rewind_required") return { label: "Rewind", tone: "warn" };
    return null;
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const existingTags = useMemo(() => {
    const all: string[] = [];
    for (const item of items) {
      for (const tag of item.tags ?? []) {
        if (!all.includes(tag)) all.push(tag);
      }
    }
    return all.sort();
  }, [items]);

  const updateItemTags = async (itemId: string, wsId: string, tags: string[]) => {
    const normalized = normalizeTags(tags);
    const res = await fetch(`/api/work-items/${encodeURIComponent(itemId)}/tags?workspace=${encodeURIComponent(wsId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags: normalized }),
    });
    if (!res.ok) return;
    const updated = (await res.json()) as WorkItemSummary;
    setItems((prev) =>
      prev.map((it) => (it.id === itemId && (!it.workspace || it.workspace === wsId) ? { ...it, tags: updated.tags } : it)),
    );
  };

  const launchIntakeChat = (overrideWs?: string) => {
    const wsId = overrideWs || activeWs || primaryWs;
    if (!wsId) return;
    setNewMenuOpen(false);
    setActiveSection("workspaces");
    setPendingChatLaunch({
      nonce: Date.now(),
      workspace: wsId,
      runner: defaultWorkspaceRunner,
      purpose: "intake",
      title: "PRD intake",
    });
  };

  const matchesSearch = (item: WorkItemSummary) => {
    if (!normalizedQuery) return true;
    const tagQuery = normalizedQuery.replace(/^#+/, "");
    return (
      item.id.toLowerCase().includes(normalizedQuery) ||
      item.title.toLowerCase().includes(normalizedQuery) ||
      item.stage.toLowerCase().includes(normalizedQuery) ||
      (item.tags ?? []).some((t) => t.toLowerCase().includes(tagQuery))
    );
  };

  const filteredItems = items.filter((item) => {
    if ((!item.archived && isClosedGitHubIssue(item)) || !matchesSearch(item)) return false;
    if (boardFilter === "all") return true;
    if (boardFilter === "FEATURE") return item.type === "FEATURE";
    if (boardFilter === "ISSUE") return item.type === "ISSUE";
    return item.gate === "awaiting_approval" || item.gate === "rewind_required";
  });

  const filteredTicketCards = ticketCards.filter((tc) => {
    const parent = items.find((item) => item.id === tc.parent_id && item.workspace === tc.workspace);
    if (parent?.archived || parent?.draft || isClosedGitHubIssue(parent)) return false;
    if (normalizedQuery) {
      const hitSelf =
        tc.id.toLowerCase().includes(normalizedQuery) ||
        tc.title.toLowerCase().includes(normalizedQuery) ||
        tc.parent_id.toLowerCase().includes(normalizedQuery);
      if (!hitSelf && !(parent && matchesSearch(parent))) return false;
    }
    if (boardFilter === "all") return true;
    if (!parent) return false;
    if (boardFilter === "FEATURE") return parent.type === "FEATURE";
    if (boardFilter === "ISSUE") return parent.type === "ISSUE";
    return parent.gate === "awaiting_approval" || parent.gate === "rewind_required";
  });

  const toggleWorkspace = (id: string) => {
    setSelectedWorkspaces((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev;
        return prev.filter((w) => w !== id);
      }
      return [...prev, id];
    });
  };

  const selectAllWorkspaces = () => {
    setSelectedWorkspaces(workspaces.map((w) => w.id));
  };

  const changeNavigationLayout = (layout: NavigationLayout) => {
    if (layout === navigationLayout) return;

    const panel = pagePanelRef.current;
    if (panel && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const updateLayout = () => {
        const before = panel.getBoundingClientRect();
        panel.getAnimations().find((animation) => animation.id === "navigation-page")?.cancel();
        flushSync(() => setNavigationLayout(layout));
        const after = panel.getBoundingClientRect();
        const style = getComputedStyle(panel);
        const inlineOffset = style.direction === "rtl" ? after.right - before.right : before.left - after.left;
        const marginInlineStart = style.marginInlineStart;
        const marginBlockStart = style.marginBlockStart;

        const phaseDuration = Number(style.getPropertyValue("--navigation-layout-phase-ms"));
        const easing = style.getPropertyValue("--navigation-layout-easing").trim();
        const start = {
          marginInlineStart: `calc(${marginInlineStart} + ${inlineOffset}px)`,
          marginBlockStart: `calc(${marginBlockStart} + ${before.top - after.top}px)`,
          easing,
        };
        const end = { marginInlineStart, marginBlockStart };

        // Reclaim the outgoing navigation's space before making room on the other axis.
        panel.animate(
          [
            start,
            {
              marginInlineStart: layout === "topbar" ? end.marginInlineStart : start.marginInlineStart,
              marginBlockStart: layout === "sidebar" ? end.marginBlockStart : start.marginBlockStart,
              offset: 0.5,
              easing,
            },
            end,
          ],
          { id: "navigation-page", duration: phaseDuration * 2 },
        );
      };

      if (document.startViewTransition && CSS.supports("selector(:active-view-transition-type(navigation-layout))")) {
        document.startViewTransition({ types: ["navigation-layout"], update: updateLayout });
      } else {
        updateLayout();
      }
    } else {
      setNavigationLayout(layout);
    }

    try {
      window.localStorage.setItem(NAVIGATION_LAYOUT_KEY, layout);
    } catch {
      // The preference still applies for this session when storage is unavailable.
    }
  };

  const toggleSidebar = () => {
    const collapsed = !sidebarCollapsed;
    setSidebarCollapsed(collapsed);
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    } catch {
      // The preference still applies for this session when storage is unavailable.
    }
  };

  const selectMainSection = useCallback((section: MainSection) => {
    if (section === activeSection) {
      if (section === "board") setActiveView("board");
      return;
    }
    if (activeSection === "icm" && icmDirty) {
      setPendingSection(section);
      return;
    }
    setActiveSection(section);
    if (section === "board") setActiveView("board");
  }, [activeSection, icmDirty]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !event.altKey || event.defaultPrevented || event.isComposing ||
        event.ctrlKey || event.metaKey || event.shiftKey
      ) return;

      // On macOS, Option changes the character in event.key.
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
      if (!digit) return;
      const index = Number(digit[1]) - 1;
      const destination = MAIN_NAVIGATION[index];
      if (!destination || document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return;

      event.preventDefault();
      if (event.repeat) return;
      selectMainSection(destination.id);
      mainNavigationRef.current?.querySelectorAll("button")[index]?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectMainSection]);

  const showBoardSearch = activeSection === "board" && activeView === "board" && workspaces.length > 0;

  useEffect(() => {
    if (!showBoardSearch || drawerOpen || newModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.defaultPrevented || e.key.toLowerCase() !== "k" || (!e.metaKey && !e.ctrlKey)) return;
      e.preventDefault();
      boardSearchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, newModalOpen, showBoardSearch]);

  const sortSyncedIssuesDescending = (list: WorkItemSummary[]) => {
    const ghNumber = (item: WorkItemSummary) => {
      if (!item.github_linked) return null;
      const match = /^GH-(\d+)$/.exec(item.id);
      return match ? Number(match[1]) : null;
    };
    const synced = list
      .filter((item) => item.github_linked)
      .sort((a, b) => (ghNumber(b) ?? 0) - (ghNumber(a) ?? 0));
    const rest = list.filter((item) => !item.github_linked);
    return [...synced, ...rest];
  };

  const boardColumns: {
    id: "draft" | "planning" | "ready_to_dev" | "in_progress" | "verification" | "delivery";
    title: string;
    stages: Stage[];
    kind: "draft" | "epic" | "tickets" | "exec" | "delivery";
  }[] = [
    { id: "draft", title: "Draft", stages: [], kind: "draft" },
    { id: "planning", title: "Planning", stages: ["triage", "brief", "spec", "design"], kind: "epic" },
    { id: "ready_to_dev", title: "Ready to Dev", stages: ["tickets"], kind: "tickets" },
    { id: "in_progress", title: "In Progress", stages: ["dev"], kind: "exec" },
    { id: "verification", title: "Verification", stages: ["verification"], kind: "exec" },
    { id: "delivery", title: "Delivery", stages: ["delivery"], kind: "delivery" },
  ];

  const focusPageHeading = () => {
    requestAnimationFrame(() => document.getElementById("engineer-page-title")?.focus());
  };

  const expandBoardColumn = (column: typeof activeExecCol | typeof activeIntakeCol) => {
    if (column === "planning" || column === "draft") setActiveIntakeCol(column);
    else setActiveExecCol(column);
    requestAnimationFrame(() => document.getElementById(`board-column-${column}`)?.focus());
  };

  const openEmbeddingSettings = () => {
    setSettingsTab("embeddings");
    setActiveSection("settings");
  };

  const boardFilters = [
    { id: "all", label: "All" },
    { id: "FEATURE", label: "Features" },
    { id: "ISSUE", label: "Issues" },
    { id: "gate", label: `Needs gate (${reviewItems.length})` },
  ] as const;
  const usesMacShortcuts = /Mac|iPhone|iPad/.test(navigator.platform);
  const searchShortcut = usesMacShortcuts ? "⌘K" : "Ctrl K";
  const filledControl = "bg-text-primary text-background-primary-default hover:bg-text-primary active:bg-text-primary";

  const activeWorkspaceId = activeWs;
  const sectionTitle =
    activeSection === "board" && activeView === "review"
      ? "Review Board"
      : MAIN_NAVIGATION.find(({ id }) => id === activeSection)?.label;

  const usesSidebar = navigationLayout === "sidebar";
  const expandSidebarOnDesktop = usesSidebar && !sidebarCollapsed;
  const sidebarAction = sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar";
  const brandLogo = theme === "light" ? "/ecplane-logo-light.webp" : "/ecplane-logo-dark.webp";
  const NavigationContainer = usesSidebar ? "aside" : "header";
  const mainNavigation = (
    <nav
      ref={mainNavigationRef}
      className={cx(
        "flex gap-0.5 p-1",
        usesSidebar
          ? cx("relative min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto px-1.5", sidebarCollapsed && "lg:pointer-events-none")
          : "col-span-2 col-start-1 row-start-2 flex-wrap items-center justify-center md:col-span-1 md:col-start-2 md:row-start-1",
      )}
      aria-label="Main navigation"
    >
      {MAIN_NAVIGATION.map(({ id, label, path }, index) => {
        const active = activeSection === id;
        const shortcut = `${usesMacShortcuts ? "Option" : "Alt"} + ${index + 1}`;
        const button = (
          <Button
            variant="ghost"
            aria-label={usesSidebar ? label : undefined}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts={`Alt+${index + 1}`}
            title={usesSidebar ? undefined : `${label} (${shortcut})`}
            onClick={() => selectMainSection(id)}
            className={cx(
              "h-11 rounded-lg transition-colors duration-150 focus-visible:ring-offset-0",
              usesSidebar
                ? "relative mx-0.5 h-9 shrink-0 justify-start px-2.25 text-body-medium focus-visible:ring-inset [&>span]:px-0"
                : "flex-1 px-1.5 sm:flex-none sm:px-3 md:h-10",
              usesSidebar && sidebarCollapsed && "lg:pointer-events-auto",
              active && !usesSidebar && "text-body-2-medium",
              active
                ? filledControl
                : cx(
                    "bg-transparent text-text-secondary active:bg-transparent active:text-text-primary",
                    usesSidebar ? "hover:bg-background-secondary-hover hover:text-text-primary" : "text-body-2-regular hover:bg-transparent hover:text-text-primary",
                    expandSidebarOnDesktop && "lg:hover:bg-transparent",
                  ),
            )}
          >
            {usesSidebar ? (
              <span className="flex min-w-0 items-center gap-3">
                <SidebarOutlineIcon path={path} className="size-4.5 shrink-0" />
                <span className={cx(
                  "block -translate-x-1 opacity-0 motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:ease-out rtl:translate-x-1",
                  expandSidebarOnDesktop && "lg:translate-x-0 lg:opacity-100 lg:delay-75",
                )}>{label}</span>
              </span>
            ) : label}
          </Button>
        );

        return usesSidebar ? (
          <TooltipTrigger key={id} delay={500} isDisabled={!sidebarCollapsed}>
            <Focusable>{button}</Focusable>
            <Tooltip placement="end" offset={8} showArrow={false}>
              {label} <span className="ms-1 text-text-tertiary">{shortcut}</span>
            </Tooltip>
          </TooltipTrigger>
        ) : (
          <Fragment key={id}>{button}</Fragment>
        );
      })}
    </nav>
  );

  return (
    <div className={cx(
      "grid h-dvh overflow-hidden bg-background-secondary-default",
      usesSidebar
        ? "grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
        : "grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-y-2 sm:gap-y-3",
    )}>
      <NavigationContainer
        id={usesSidebar ? "engineer-sidebar" : undefined}
        className={cx(
          usesSidebar ? "app-sidebar" : "app-topbar",
          usesSidebar
            ? cx(
                "relative ms-0.5 my-2 flex w-13 min-h-0 flex-col overflow-hidden sm:my-3 lg:motion-safe:transition-[width] lg:motion-safe:duration-300 lg:motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]",
                expandSidebarOnDesktop && "lg:w-54",
              )
            : "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-separator-border bg-background-primary-default px-3 py-2 sm:px-5 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:py-3 xl:px-6",
        )}
      >
        {usesSidebar && (
          <TooltipTrigger delay={500} isDisabled={!sidebarCollapsed}>
            <Focusable>
              <Button
                variant="ghost"
                size="small"
                aria-label={sidebarAction}
                aria-expanded={!sidebarCollapsed}
                aria-controls="engineer-sidebar"
                onClick={toggleSidebar}
                className={cx(
                  "peer/sidebar-toggle absolute hidden bg-transparent p-0 text-foreground-icon-secondary active:bg-transparent focus-visible:ring-offset-0 lg:inline-flex",
                  sidebarCollapsed
                    ? "inset-y-0 start-0 h-auto w-13 cursor-ew-resize rounded-none hover:bg-transparent focus-visible:ring-0 [&>span]:hidden"
                    : "end-3 top-8 z-10 size-7 -translate-y-1/2 rounded-md hover:bg-background-secondary-hover hover:text-foreground-icon-primary focus-visible:ring-inset [&>span]:p-0",
                )}
              >
                <SidebarOutlineIcon path={sidebarTogglePath} className="size-4.5 rtl:scale-x-[-1]" />
              </Button>
            </Focusable>
            <Tooltip triggerRef={sidebarExpandIconRef} placement="end" offset={8} showArrow={false}>
              Expand sidebar
            </Tooltip>
          </TooltipTrigger>
        )}
        {usesSidebar ? (
          <div className={cx(
            "pointer-events-none relative my-2 h-12 shrink-0",
            sidebarCollapsed && [
              "lg:peer-hover/sidebar-toggle:[&_.sidebar-brand-mark]:invisible lg:peer-hover/sidebar-toggle:[&_.sidebar-brand-mark]:opacity-0",
              "lg:peer-focus-visible/sidebar-toggle:[&_.sidebar-brand-mark]:invisible lg:peer-focus-visible/sidebar-toggle:[&_.sidebar-brand-mark]:opacity-0",
              "lg:peer-hover/sidebar-toggle:[&_.sidebar-expand-icon]:visible lg:peer-hover/sidebar-toggle:[&_.sidebar-expand-icon]:opacity-100",
              "lg:peer-focus-visible/sidebar-toggle:[&_.sidebar-expand-icon]:visible lg:peer-focus-visible/sidebar-toggle:[&_.sidebar-expand-icon]:opacity-100 lg:peer-focus-visible/sidebar-toggle:[&_.sidebar-expand-icon]:ring-2",
            ],
          )}>
            <div className="absolute inset-0" role="img" aria-label="ecplane">
              {/* The circle is centered 17.1% across the source image. Align it with the menu icons. */}
              <img
                src={brandLogo}
                alt=""
                width={4096}
                height={1403}
                className="sidebar-brand-mark absolute start-6.5 top-1/2 h-8.5 w-auto max-w-none -translate-x-[17.1%] -translate-y-1/2 [clip-path:inset(0_58%_0_0)] motion-safe:transition-opacity motion-safe:duration-100 rtl:translate-x-[82.9%]"
              />
              <img
                src={brandLogo}
                alt=""
                width={4096}
                height={1403}
                className={cx(
                  "absolute start-1.25 top-1/2 block h-9 w-auto max-w-none -translate-y-1/2 opacity-0 [clip-path:inset(0_0_0_42%)] motion-safe:transition-opacity motion-safe:duration-50 motion-safe:ease-in",
                  expandSidebarOnDesktop && "lg:opacity-100 motion-safe:lg:delay-75 motion-safe:lg:duration-150 motion-safe:lg:ease-out",
                )}
              />
            </div>
            <div ref={sidebarExpandIconRef} aria-hidden className="sidebar-expand-icon invisible absolute start-2.5 top-1/2 hidden size-8 -translate-y-1/2 items-center justify-center rounded-lg bg-background-secondary-hover text-foreground-icon-secondary opacity-0 ring-inset ring-border-focus-ring motion-safe:transition-opacity motion-safe:duration-100 lg:flex">
              <SidebarOutlineIcon path={sidebarTogglePath} className="size-4.5 rtl:scale-x-[-1]" />
            </div>
          </div>
        ) : (
          <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-4">
            <img src={brandLogo} alt="ecplane" width={4096} height={1403} className="block h-auto w-32 object-contain md:w-36" />
            <span aria-hidden className="hidden h-6 border-s border-separator-border md:block" />
          </div>
        )}

        {mainNavigation}

        <div className={cx(
          "flex shrink-0 items-center",
          usesSidebar
            ? cx(
                "relative flex-col gap-2 px-1 py-1",
                expandSidebarOnDesktop && "lg:items-start",
                sidebarCollapsed && "lg:pointer-events-none lg:[&_button]:pointer-events-auto",
              )
            : "col-start-2 row-start-1 justify-self-end gap-2 md:col-start-3",
        )}>
          <AgentLimitsMenu
            limits={agentLimits}
            loading={agentLimitsLoading}
            onRefresh={() => void fetchAgentLimits(true)}
            layout={navigationLayout}
            sidebarCollapsed={sidebarCollapsed}
          />
          {!usesSidebar && agentLimits.length > 0 && (
            <span aria-hidden className="h-6 shrink-0 border-s border-separator-border" />
          )}
          <ThemeToggle
            collapsed
            className={cx(
              "size-11 md:size-10",
              usesSidebar
                ? cx("rounded-full border border-separator-border bg-background-primary-default shadow-xs", expandSidebarOnDesktop && "lg:hidden")
                : "rounded-lg hover:bg-transparent",
            )}
          />
          {expandSidebarOnDesktop && <ThemeToggle appearance="sidebar-segmented" className="hidden lg:flex" />}
        </div>
      </NavigationContainer>

      <div ref={pagePanelRef} className={cx(
        "@container/shell me-2 mb-2 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-xs sm:me-5 sm:mb-3 sm:rounded-3xl",
        usesSidebar ? "ms-0.5 mt-2 sm:mt-3" : "ms-2 sm:ms-5 sm:mt-2",
      )}>
        <div className="@container/topbar shrink-0 border-b border-separator-border bg-background-primary-default">
          <div className={cx(
            "grid min-h-14 items-start gap-x-3 gap-y-2 p-3 @lg/topbar:px-4",
            showBoardSearch && "@min-[74rem]/topbar:grid-cols-[auto_minmax(0,1fr)]",
          )}>
            <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-2">
              {activeSection === "board" ? (
                <>
                  <h1
                    id="engineer-page-title"
                    tabIndex={-1}
                    className={showBoardSearch ? "sr-only" : "shrink-0 text-title-3-semibold text-text-primary focus-visible:outline-border-focus-ring"}
                  >
                    {sectionTitle}
                  </h1>
                  <PopoverTrigger>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={workspaces.length === 0}
                      aria-label="Select workspaces"
                      leadingIcon={RiFolder3Line}
                      trailingIcon={RiArrowDownSLine}
                      className="h-10 justify-start rounded-lg bg-background-secondary-default px-2.5 text-body-2-medium text-text-primary hover:bg-background-secondary-hover active:bg-background-primary-active"
                    >
                      <span className="block max-w-36 truncate">
                        {selectedWorkspaces.length === 0
                          ? "Workspaces"
                          : selectedWorkspaces.length === workspaces.length && workspaces.length > 1
                            ? `All workspaces (${workspaces.length})`
                            : selectedWorkspaces.length === 1
                              ? selectedWorkspaces[0]
                              : `${selectedWorkspaces.length} workspaces`}
                      </span>
                    </Button>
                    <Popover placement="bottom start" className="w-64 p-2">
                      <div className="flex items-center justify-between px-2 py-1.5">
                        <span className="text-caption-1-semibold text-text-secondary">Workspaces</span>
                        {workspaces.length > 1 && (
                          <button
                            type="button"
                            onClick={selectAllWorkspaces}
                            className="cursor-pointer text-caption-1-medium text-accent-600 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring rounded"
                          >
                            Select all
                          </button>
                        )}
                      </div>
                      <ul className="mt-1 flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                        {workspaces.map((workspace) => {
                          const checked = selectedWorkspaces.includes(workspace.id);
                          return (
                            <li key={workspace.id}>
                              <button
                                type="button"
                                onClick={() => toggleWorkspace(workspace.id)}
                                className={cx(
                                  "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start text-body-regular transition-colors outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                                  checked
                                    ? "bg-accent-50 text-accent-600"
                                    : "text-text-primary hover:bg-background-secondary-hover",
                                )}
                              >
                                <span className="truncate font-mono text-caption-1-medium">{workspace.id}</span>
                                {checked && <RiCheckLine aria-hidden className="size-4 shrink-0 text-accent-600" />}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="mt-1.5 border-t border-separator-border pt-1.5">
                        <button
                          type="button"
                          onClick={() => setAddWorkspaceOpen(true)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-caption-1-medium text-text-secondary outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <RiAddLine aria-hidden className="size-3.5 shrink-0" />
                          <span>Add workspace</span>
                        </button>
                      </div>
                    </Popover>
                  </PopoverTrigger>
                  {showBoardSearch && (
                    <>
                      <span aria-hidden className="hidden h-6 border-s border-separator-border @min-[44rem]/topbar:mx-2 @min-[44rem]/topbar:block" />
                      <div role="group" aria-label="Filter work items" className="flex flex-wrap gap-2">
                        {boardFilters.map(({ id, label }) => (
                          <Button
                            key={id}
                            variant="secondary"
                            size="small"
                            aria-pressed={boardFilter === id}
                            className={cx("h-10 rounded-lg px-2.5 text-body-2-medium", boardFilter === id && filledControl)}
                            onClick={() => setBoardFilter(id)}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                      <Button
                        ref={reviewBoardTriggerRef}
                        variant="ghost"
                        size="small"
                        trailingIcon={RiArrowRightLine}
                        className="h-10 rounded-lg bg-transparent px-2.5 text-body-2-medium text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary active:bg-background-primary-active"
                        onClick={() => {
                          setActiveView("review");
                          setStatusMsg("");
                          focusPageHeading();
                        }}
                      >
                        Review Board ({reviewItems.length})
                      </Button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h1 id="engineer-page-title" tabIndex={-1} className="text-title-2-semibold text-text-primary focus-visible:outline-border-focus-ring">
                      {sectionTitle}
                    </h1>
                    {activeSection === "icm" && activeWorkspaceId && (
                      <Chip variant="caption" color="soft">{activeWorkspaceId}</Chip>
                    )}
                    {activeSection === "icm" && workspacesLoaded && !activeWorkspaceId && (
                      <Button size="small" variant="secondary" onClick={() => setAddWorkspaceOpen(true)}>Add Workspace</Button>
                    )}
                    {activeSection === "dashboard" && workspaces.length > 0 && (
                      <Chip variant="caption" color="soft">
                        All {dashboard?.workspaces.length ?? workspaces.length} workspaces
                      </Chip>
                    )}
                  </div>
                  {activeSection === "dashboard" && workspaces.length > 0 && (
                    <Button
                      size="small"
                      variant="secondary"
                      leadingIcon={RiRefreshLine}
                      isDisabled={dashboardLoading}
                      onClick={() => void fetchDashboard()}
                      className="ms-auto h-10 rounded-lg px-2.5 text-body-2-medium"
                    >
                      Refresh
                    </Button>
                  )}
                </>
              )}
            </div>

            {showBoardSearch && (
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 @min-[34rem]/topbar:flex @min-[34rem]/topbar:justify-end">
                <div className="col-span-2 flex h-10 min-w-0 items-center gap-1.5 rounded-lg border border-border-button-default bg-background-secondary-default px-1.5 transition-colors focus-within:border-border-focus-ring @min-[34rem]/topbar:flex-1 @min-[74rem]/topbar:max-w-80">
                  <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center text-foreground-icon-tertiary">
                    <RiSearchLine className="size-4" />
                  </span>
                  <input
                    ref={boardSearchInputRef}
                    type="text"
                    aria-label="Search cards"
                    aria-keyshortcuts="Meta+K Control+K"
                    placeholder="Search cards or #tag…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && searchQuery) {
                        e.preventDefault();
                        setSearchQuery("");
                      }
                    }}
                    className="h-8 min-w-0 flex-1 bg-transparent px-0.5 text-body-regular text-text-primary placeholder:text-text-placeholder outline-none"
                  />
                  <kbd aria-hidden className="hidden shrink-0 rounded-md border border-separator-border bg-background-primary-default px-1.5 text-caption-1-medium text-text-tertiary @min-[30rem]/topbar:inline-flex">
                    {searchShortcut}
                  </kbd>
                </div>
                <PopoverTrigger
                  isOpen={newMenuOpen}
                  onOpenChange={(open) => {
                    setNewMenuOpen(open);
                    if (!open) {
                      setNewMenuStep("root");
                      setNewMenuWsQuery("");
                    }
                  }}
                >
                  <Button
                    variant="secondary"
                    size="small"
                    leadingIcon={RiAddLine}
                    aria-label="New Work Item"
                    className={cx(
                      "col-start-2 h-10 justify-self-end rounded-lg px-2.5 text-body-2-medium",
                      filledControl,
                    )}
                  >
                    New Work Item
                  </Button>
                  <Popover placement="bottom end" className="w-64 p-1.5">
                    {newMenuStep === "root" ? (
                      <div className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setNewWorkspace(activeWs || primaryWs);
                            setNewMenuOpen(false);
                            changeNewModal(true);
                          }}
                          className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <RiAddLine aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" />
                          <span className="flex flex-col">
                            <span className="text-body-2-medium text-text-primary">Manual input</span>
                            <span className="text-caption-2-regular text-text-secondary">Create one work item directly</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={!activeWs && !primaryWs && workspaces.length === 0}
                          onClick={() => {
                            if (selectedWorkspaces.length > 1) {
                              setNewMenuWsQuery("");
                              setNewMenuStep("workspace");
                            } else {
                              launchIntakeChat(selectedWorkspaces[0] || activeWs || primaryWs);
                            }
                          }}
                          className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:opacity-50"
                        >
                          <RiChat3Line aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-600" />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="text-body-2-medium text-text-primary">Assisted by agent</span>
                            <span className="text-caption-2-regular text-text-secondary">Break down a PRD into atomic items</span>
                          </span>
                          {selectedWorkspaces.length > 1 && (
                            <RiArrowRightLine aria-hidden className="mt-1 size-3.5 shrink-0 text-foreground-icon-tertiary" />
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-1 px-1 pt-0.5">
                          <button
                            type="button"
                            aria-label="Back"
                            onClick={() => setNewMenuStep("root")}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary outline-none hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                          >
                            <RiArrowLeftLine aria-hidden className="size-3.5" />
                          </button>
                          <span className="text-caption-1-semibold text-text-secondary">Choose workspace</span>
                        </div>
                        <SearchField
                          size="small"
                          shape="rounded"
                          aria-label="Filter workspaces"
                          placeholder="Filter workspaces…"
                          value={newMenuWsQuery}
                          onChange={setNewMenuWsQuery}
                        />
                        <ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
                          {selectedWorkspaces
                            .filter((wsId) =>
                              wsId.toLowerCase().includes(newMenuWsQuery.trim().toLowerCase()),
                            )
                            .map((wsId) => (
                              <li key={wsId}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNewMenuStep("root");
                                    setNewMenuWsQuery("");
                                    launchIntakeChat(wsId);
                                  }}
                                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-start text-body-2-medium text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                                >
                                  <RiFolder3Line aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                                  <span className="truncate">{wsId}</span>
                                </button>
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                  </Popover>
                </PopoverTrigger>
              </div>
            )}
          </div>
        </div>

        <main
          className={cx(
            "flex min-h-0 flex-1 flex-col overflow-hidden bg-background-full",
            (activeSection === "dashboard" || (activeSection === "board" && activeView === "board")) &&
              "bg-background-primary-default dark:bg-background-full",
          )}
          aria-labelledby="engineer-page-title"
        >
        {workspaces.length > 0 && (
          <div
            className={
              activeSection === "workspaces"
                ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                : "hidden"
            }
          >
            <WorkspaceChatView
              isVisible={activeSection === "workspaces"}
              workspaces={workspaces}
              activeWorkspace={activeWs}
              defaultRunner={defaultWorkspaceRunner}
              existingTags={existingTags}
              pendingLaunch={pendingChatLaunch}
              onConsumeLaunch={() => setPendingChatLaunch(null)}
              onWorkspacesChanged={fetchWorkspaces}
              onWorkItemsCreated={() => {
                void fetchItems();
              }}
              onAddWorkspace={() => setAddWorkspaceOpen(true)}
              onSelectWorkItem={(itemId, wsId) => {
                const targetWs = wsId || primaryWs;
                if (targetWs && !selectedWorkspaces.includes(targetWs)) {
                  setSelectedWorkspaces((prev) => [...prev, targetWs]);
                }
                setActiveSection("board");
                setActiveView("board");
                setSelectedRef({ workspace: targetWs, itemId });
              }}
              onOpenEmbeddingSettings={openEmbeddingSettings}
              theme={theme}
            />
          </div>
        )}
        {activeSection === "icm" ? (
          <Suspense fallback={<p role="status" className="p-4 text-body-regular text-text-secondary">Loading ICM…</p>}>
            <IcmWorkspaceView workspaceId={activeWorkspaceId} workspaces={workspaces} onDirtyChange={setIcmDirty} />
          </Suspense>
        ) : activeSection !== "settings" && workspacesLoaded && workspaces.length === 0 ? (
          <WorkspaceEmptyState
            section={activeSection}
            theme={theme}
            onAddWorkspace={() => setAddWorkspaceOpen(true)}
            onOpenSettings={() => setActiveSection("settings")}
          />
        ) : activeSection === "dashboard" ? (
          <DashboardView
            selectedWorkspaces={selectedWorkspaces}
            workspaces={workspaces}
            agentSettings={agentSettings}
            dashboard={dashboard}
            onSelectWorkItem={(itemId, wsId) => {
              const targetWs = wsId || primaryWs;
              if (targetWs && !selectedWorkspaces.includes(targetWs)) {
                setSelectedWorkspaces((prev) => [...prev, targetWs]);
              }
              setActiveSection("board");
              setActiveView("board");
              setSelectedRef({ workspace: targetWs, itemId });
            }}
            onToggleWorkspace={toggleWorkspace}
          />
        ) : activeSection === "workspaces" ? null : activeSection === "settings" ? (
          <EngineerSettings
            workspaces={workspaces}
            gcloudStatus={gcloudStatus}
            checkingGcloud={checkingGcloud}
            settingsVersion={settingsVersion}
            onCheckGcloud={checkGcloudStatus}
            onOpenGcloudModal={() => setGcloudModalOpen(true)}
            onAgentsChanged={setAgentSettings}
            navigationLayout={navigationLayout}
            onNavigationLayoutChange={changeNavigationLayout}
            initialTab={settingsTab}
          />
        ) : activeView === "board" ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 @lg/shell:px-4 @min-[57rem]/shell:flex-row @min-[57rem]/shell:gap-4">
              {boardColumns.map((col) => {
                const colItems = sortSyncedIssuesDescending(
                  filteredItems.filter(
                    (item) => col.kind === "draft"
                      ? item.draft && !item.archived
                      : !item.draft && (col.stages.includes(item.stage) ||
                        (col.kind === "epic" && item.stage === "tickets" && item.tickets.length === 0))
                  )
                );
                const colTickets = filteredTicketCards.filter((tc) => col.stages.includes(tc.board_stage));
                const unslicedItems =
                  col.kind === "exec"
                    ? colItems.filter((i) => i.tickets.length === 0)
                    : [];
                const colCount =
                  col.kind === "tickets"
                    ? colTickets.length
                    : col.kind === "exec"
                      ? colTickets.length + unslicedItems.length
                      : colItems.length;

                const dot = col.kind === "delivery"
                  ? "bg-notification-success-foreground"
                  : col.id === "in_progress"
                    ? "bg-accent-500"
                    : col.id === "verification"
                      ? "bg-status-yellow-text"
                      : "bg-text-tertiary";
                const pairedColumn = col.id === "draft" || col.id === "planning"
                  ? activeIntakeCol : activeExecCol;

                if (col.id !== "ready_to_dev" && col.id !== "verification" && col.id !== pairedColumn) {
                  const columnId = col.id;
                  return (
                    <button type="button" aria-expanded={false}
                      key={col.id}
                      onClick={() => expandBoardColumn(columnId)}
                      title={`Expand ${col.title} column`}
                      className={cx(
                        "flex min-h-11 shrink-0 cursor-pointer items-center gap-2.5 rounded-2xl border border-separator-border bg-background-secondary-default px-3 py-2 transition-colors hover:border-border-button-hover hover:bg-background-secondary-hover @min-[57rem]/shell:w-12 @min-[57rem]/shell:flex-col @min-[57rem]/shell:justify-start @min-[57rem]/shell:gap-3 @min-[57rem]/shell:px-0 @min-[57rem]/shell:py-3.5",
                        actionFocus
                      )}
                    >
                      <span
                        className={cx(
                          "block rounded-md px-1.5 py-0.5 text-caption-1-semibold font-mono",
                          col.kind === "delivery" && colCount > 0
                            ? "bg-notification-success-background text-notification-success-foreground"
                            : "border border-separator-border bg-background-primary-default text-text-secondary"
                        )}
                      >
                        {colCount}
                      </span>
                      <span aria-hidden className={cx("block size-2 shrink-0 rounded-full", dot)} />
                      <span className="block delivery-rail-label text-body-semibold text-text-secondary">
                        {col.title}
                      </span>
                    </button>
                  );
                }

                return (
                  <div
                    key={col.id}
                    className="flex shrink-0 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-secondary-default @min-[57rem]/shell:min-w-56 @min-[57rem]/shell:flex-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <span aria-hidden className={cx("size-2 rounded-full", dot)} />
                        <h2 tabIndex={-1} id={`board-column-${col.id}`} className="text-headline-semibold text-text-primary">
                          {col.title}
                        </h2>
                      </div>
                      <div className="flex items-center gap-2">
                        {col.kind === "draft" && (
                          <Button
                            variant="secondary"
                            size="small"
                            leadingIcon={RiRefreshLine}
                            aria-label="Refresh drafts from GitHub"
                            disabled={!activeWs || draftRefresh?.busy}
                            onClick={() => void refreshDrafts()}
                          >
                            Refresh
                          </Button>
                        )}
                        <span className="rounded-md border border-separator-border bg-background-primary-default px-2 py-0.5 text-caption-1-medium font-mono text-text-secondary">
                          {colCount}
                        </span>
                      </div>
                    </div>
                    {col.kind === "draft" && currentDraftRefresh?.message && (
                      <p
                        role="status"
                        className={cx(
                          "border-b border-separator-border px-3.5 py-2 whitespace-pre-line wrap-anywhere text-caption-1-regular",
                          currentDraftRefresh.error ? "text-text-error-primary" : "text-text-secondary"
                        )}
                      >
                        {currentDraftRefresh.message}
                      </p>
                    )}

                    <div className="flex flex-1 flex-col gap-2.5 p-2.5 @min-[57rem]/shell:overflow-y-auto">
                      {col.kind === "draft" || col.kind === "epic" || col.kind === "delivery" ? (
                        colItems.map((item) => {
                          const g = gateBadgeInfo(item.gate);
                          const planningStages: Stage[] = ["brief", "spec", "design", "tickets"];
                          const activeStageIdx = planningStages.indexOf(item.stage);
                          return (
                            <div
                              role="button"
                              tabIndex={0}
                              aria-haspopup="dialog"
                              key={`${item.workspace ?? ""}\0${item.id}`}
                              onClick={() => openCard(item)}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  openCard(item);
                                }
                              }}
                              className={cx(
                                "group flex flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default p-3.5 shadow-2xs cursor-pointer transition-colors hover:border-border-button-hover",
                                actionFocus
                              )}
                            >
                              <span className="flex w-full min-w-0 items-center justify-between gap-2">
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <WorkTypeIcon type={item.type} />
                                  <span className="truncate text-caption-1-medium font-mono text-text-secondary">
                                    {item.id}
                                  </span>
                                </span>
                                {g ? (
                                  <span className="shrink-0 rounded-md bg-status-yellow-background px-2 py-0.5 text-caption-1-medium text-status-yellow-text">
                                    {g.label}
                                  </span>
                                ) : col.kind !== "epic" ? (
                                  <span className="shrink-0 rounded-md bg-background-secondary-default px-2 py-0.5 text-caption-1-medium text-text-secondary">
                                    {item.draft ? "Draft" : stageBadgeLabel(item.stage)}
                                  </span>
                                ) : null}
                              </span>
                              <span className="block text-body-medium text-text-primary">{item.title}</span>
                              {((item.tags && item.tags.length > 0) ||
                                item.github_issue_type ||
                                (item.github_assignees && item.github_assignees.length > 0) ||
                                (item.pull_requests && item.pull_requests.length > 0)) && (
                                <span className="flex items-end justify-between gap-2 pt-0.5">
                                  <span className="flex flex-wrap gap-1">
                                    {item.tags?.slice(0, 3).map((tag) => (
                                      <TagChip key={tag} tag={tag} />
                                    ))}
                                    {(item.tags?.length ?? 0) > 3 && (
                                      <span className="text-caption-2-regular text-text-tertiary">+{item.tags!.length - 3}</span>
                                    )}
                                  </span>
                                  <span className="ms-auto flex shrink-0 items-center gap-1.5">
                                    {item.github_issue_type && <GitHubIssueTypeBadge type={item.github_issue_type} />}
                                    <PullRequestLinks pullRequests={item.pull_requests} />
                                    {item.github_assignees && item.github_assignees.length > 0 && (
                                      <GitHubAssigneeStack assignees={item.github_assignees} />
                                    )}
                                  </span>
                                </span>
                              )}
                              {!item.draft && col.kind === "epic" && (
                                <span className="flex items-center gap-2 pt-0.5">
                                  <span className="flex items-center gap-1" aria-hidden>
                                    {planningStages.map((st, idx) => (
                                      <span
                                        key={st}
                                        className={cx(
                                          "size-1.5 rounded-full",
                                          idx <= activeStageIdx ? "bg-accent-500" : "bg-separator-border-strong"
                                        )}
                                      />
                                    ))}
                                  </span>
                                  <span className="text-caption-1-medium text-text-tertiary">
                                    {stageBadgeLabel(item.stage)}
                                  </span>
                                </span>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <>
                          {(() => {
                            const grouped = new Map<string, { workspace: string; parentId: string; tickets: TicketCard[] }>();
                            for (const tc of colTickets) {
                              const ws = tc.workspace ?? "";
                              const groupKey = `${ws}\0${tc.parent_id}`;
                              const existing = grouped.get(groupKey);
                              if (existing) {
                                existing.tickets.push(tc);
                              } else {
                                grouped.set(groupKey, { workspace: ws, parentId: tc.parent_id, tickets: [tc] });
                              }
                            }
                            return Array.from(grouped.entries()).map(([groupKey, { workspace: groupWs, parentId, tickets: childTickets }]) => {
                              const parent = items.find((i) => i.id === parentId && (i.workspace ?? "") === groupWs);
                              const totalTickets = parent?.tickets.length ?? childTickets.length;
                              return (
                                <div
                                  key={groupKey}
                                  className="flex flex-col gap-1.5 rounded-xl border border-separator-border bg-background-tertiary-default/45 p-1.5"
                                >
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    aria-haspopup="dialog"
                                    aria-disabled={!parent}
                                    onClick={() => parent && openCard(parent)}
                                    onKeyDown={(e) => {
                                      if (e.target !== e.currentTarget) return;
                                      if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        if (parent) openCard(parent);
                                      }
                                    }}
                                    className={cx(
                                      "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 cursor-pointer transition-colors hover:bg-background-primary-default/70 disabled:cursor-default",
                                      actionFocus
                                    )}
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <WorkTypeIcon type={parent?.type ?? "ISSUE"} />
                                      <span className="shrink-0 text-caption-1-medium font-mono text-text-secondary">
                                        {parentId}
                                      </span>
                                      <span aria-hidden className="text-caption-1-medium text-text-tertiary">·</span>
                                      <span className="truncate text-body-2-semibold text-text-primary">
                                        {parent?.title ?? childTickets[0]?.parent_title}
                                      </span>
                                      <PullRequestLinks pullRequests={parent?.pull_requests} />
                                    </span>
                                    <span className="shrink-0 rounded-md bg-background-primary-default/80 px-2 py-0.5 text-caption-1-medium font-mono text-text-tertiary">
                                      {childTickets.length}/{totalTickets}
                                    </span>
                                  </div>
                                  <div className="flex flex-col gap-1.5">
                                    {childTickets.map((t) => {
                                      const parentSiblings = ticketCards.filter(
                                        (c) => c.parent_id === t.parent_id && (c.workspace ?? "") === (t.workspace ?? ""),
                                      );
                                      const stateBadge = renderTicketStateBadge(t, parentSiblings, { compact: true });
                                      return (
                                        <button type="button" aria-haspopup="dialog"
                                          key={`${t.workspace ?? ""}\0${t.parent_id}/${t.file}`}
                                          onClick={() => openTicketCard(t)}
                                          className={cx(
                                            "flex flex-col gap-2 rounded-lg border border-separator-border bg-background-primary-default p-3 shadow-2xs cursor-pointer transition-colors hover:border-border-button-hover text-start",
                                            actionFocus
                                          )}
                                        >
                                          <span className="flex w-full min-w-0 items-center justify-between gap-2">
                                            <span className="truncate text-caption-1-medium font-mono text-text-secondary">
                                              {t.id}
                                            </span>
                                            {stateBadge}
                                          </span>
                                          <span className="block text-body-medium text-text-primary">{t.title}</span>
                                          <span className="flex items-center gap-1.5 text-caption-1-medium text-text-tertiary">
                                            <RiGitRepositoryLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                                            <span className="truncate">{t.target_repo}</span>
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            });
                          })()}
                          {unslicedItems.map((item) => (
                            <div
                              role="button"
                              tabIndex={0}
                              aria-haspopup="dialog"
                              key={`${item.workspace ?? ""}\0${item.id}`}
                              onClick={() => openCard(item)}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  openCard(item);
                                }
                              }}
                              className={cx(
                                "flex flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default p-3.5 shadow-2xs cursor-pointer transition-colors hover:border-border-button-hover",
                                actionFocus
                              )}
                            >
                              <span className="flex w-full min-w-0 items-center justify-between gap-2">
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <WorkTypeIcon type={item.type} />
                                  <span className="truncate text-caption-1-medium font-mono text-text-secondary">
                                    {item.id}
                                  </span>
                                </span>
                                <span className="shrink-0 rounded-md bg-background-secondary-default px-2 py-0.5 text-caption-1-medium text-text-secondary">
                                  {stageBadgeLabel(item.stage)}
                                </span>
                              </span>
                              <span className="block text-body-medium text-text-primary">{item.title}</span>
                              {((item.tags && item.tags.length > 0) ||
                                item.github_issue_type ||
                                (item.github_assignees && item.github_assignees.length > 0) ||
                                (item.pull_requests && item.pull_requests.length > 0)) && (
                                <span className="flex items-end justify-between gap-2 pt-0.5">
                                  <span className="flex flex-wrap gap-1">
                                    {item.tags?.slice(0, 3).map((tag) => (
                                      <TagChip key={tag} tag={tag} />
                                    ))}
                                    {(item.tags?.length ?? 0) > 3 && (
                                      <span className="text-caption-2-regular text-text-tertiary">+{item.tags!.length - 3}</span>
                                    )}
                                  </span>
                                  <span className="ms-auto flex shrink-0 items-center gap-1.5">
                                    {item.github_issue_type && <GitHubIssueTypeBadge type={item.github_issue_type} />}
                                    <PullRequestLinks pullRequests={item.pull_requests} />
                                    {item.github_assignees && item.github_assignees.length > 0 && (
                                      <GitHubAssigneeStack assignees={item.github_assignees} />
                                    )}
                                  </span>
                                </span>
                              )}
                            </div>
                          ))}
                        </>
                      )}

                      {colCount === 0 && (
                        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-separator-border-strong px-4 py-8 text-center">
                          <RiFileList3Line aria-hidden className="size-5 text-foreground-icon-tertiary" />
                          <p className="text-caption-1-medium text-text-tertiary">
                            {col.id === "ready_to_dev" ? "No tickets ready" : "No work items"}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <ReviewBoardView
            reviewItems={reviewItems}
            activeReviewItem={activeReviewItem}
            reviewFile={reviewFile}
            reviewPreview={reviewPreview}
            canApproveReview={canApproveReview}
            statusMsg={statusMsg}
            theme={theme}
            actionFocus={actionFocus}
            stageBadgeLabel={stageBadgeLabel}
            onBackToBoard={() => {
              setActiveView("board");
              requestAnimationFrame(() => reviewBoardTriggerRef.current?.focus());
            }}
            onSelectItem={(item) =>
              setSelectedRef({ workspace: item.workspace ?? primaryWs, itemId: item.id })
            }
            onOpenWorkspace={openCard}
            onRunItemAction={(workspace, id, action, body) =>
              void runItemAction(id, action, body, undefined, workspace)
            }
          />
        )}
        </main>
      </div>

      {/* Work Item Modal (BoardUI Modal) */}
      <Modal
        isOpen={drawerOpen && Boolean(selectedItem)}
        onOpenChange={(open) => {
          if (!open && !movingDraft) closeWorkspaceDrawer();
        }}
        size="full"
        aria-label={selectedItem ? `${selectedItem.id} ${selectedItem.title}` : "Work item workspace"}
        className={cx("h-full gap-0 p-0", agentPanelOpen && agentPanelExpanded && "max-w-[min(1680px,98vw)] h-[96vh]")}
      >
        {selectedItem && (
          <div className="flex h-full flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="flex shrink-0 items-start justify-between gap-2 border-b border-separator-border bg-background-primary-default px-3 py-2.5 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="text-body-medium font-mono text-text-secondary shrink-0">
                  {selectedItem.id}
                </span>
                {selectedItem.github_issue_type && <GitHubIssueTypeBadge type={selectedItem.github_issue_type} />}
                <span className="text-text-tertiary">/</span>
                <h2 className="text-title-3-semibold text-text-primary truncate">
                  {selectedItem.title}
                </h2>
                <span className={cx(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption-1-semibold",
                  selectedDraft ? "bg-background-tertiary-default text-text-secondary" : "bg-status-yellow-background text-status-yellow-text"
                )}>
                  <span aria-hidden className="size-1.5 rounded-full bg-current" />
                  {selectedDraft ? "Draft" : stageBadgeLabel(selectedItem.stage)}
                </span>
                {(() => {
                  const g = gateBadgeInfo(selectedItem.gate);
                  if (selectedDraft || !g) return null;
                  return (
                    <span className="rounded-full border border-separator-border bg-background-secondary-default px-2.5 py-0.5 text-caption-1-semibold text-text-secondary shrink-0">
                      {g.label}
                    </span>
                  );
                })()}
                <PullRequestLinks pullRequests={selectedItem.pull_requests} />
                {selectedItem.github_assignees && selectedItem.github_assignees.length > 0 && (
                  <GitHubAssigneeStack assignees={selectedItem.github_assignees} />
                )}
                {statusMsg && (
                  <span role="status" className="basis-full text-caption-1-medium text-text-secondary">{statusMsg}</span>
                )}
                <div className="basis-full pt-1">
                  <TagInput
                    tags={selectedItem.tags ?? []}
                    onChange={(next) => void updateItemTags(selectedItem.id, selectedItem.workspace ?? activeWs, next)}
                    suggestions={existingTags}
                    placeholder="Add tag…"
                    compact
                    className="max-w-md"
                  />
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {!selectedDraft &&
                  ticketCards.some(
                    (t) =>
                      (t.workspace ?? "") === (selectedItem.workspace ?? "") &&
                      t.parent_id === selectedItem.id &&
                      (t.status === "ready" || t.status === "in_progress")
                  ) &&
                  (selectedItem.stage === "dev" || selectedItem.sequence_active) && (() => {
                    const hasPausedProgress = ticketCards.some(
                      (t) =>
                        (t.workspace ?? "") === (selectedItem.workspace ?? "") &&
                        t.parent_id === selectedItem.id &&
                        t.exec_state &&
                        t.exec_state !== "idle"
                    );
                    return (
                      <Button
                        variant={selectedItem.sequence_active ? "secondary" : "primary"}
                        size="small"
                        onClick={() => void toggleSequence(selectedItem.id, Boolean(selectedItem.sequence_active), selectedItem.workspace ?? activeWs)}
                      >
                        {selectedItem.sequence_active
                          ? "Pause Sequence"
                          : hasPausedProgress
                            ? "Resume Sequence"
                            : "Start Sequence"}
                      </Button>
                    );
                  })()}
                {!selectedDraft && (
                  <>
                    <Button
                      id="work-agent-history"
                      variant="ghost"
                      size="small"
                      leadingIcon={RiHistoryLine}
                      iconOnly
                      aria-label="Work session history"
                      title="Work session history"
                      onClick={() =>
                        showAgentHistory(
                          selectedItem.stage === "delivery" ? { kind: "work" } : { kind: "stage" },
                          "all"
                        )
                      }
                    />
                    <Button variant="secondary" size="small" leadingIcon={RiTerminalBoxLine}
                      aria-label="Start a work-wide agent session"
                      onClick={() => chooseAgent({ kind: "work" })}
                    >
                      Work agent
                    </Button>
                  </>
                )}
                <CloseButton size="md" aria-label="Close modal" disabled={movingDraft} onClick={closeWorkspaceDrawer} />
              </div>
            </div>

            {Boolean(selectedItem.ticket_errors?.length) && (
              <ul className="shrink-0 space-y-1 border-b border-separator-border px-3 py-2 text-caption-1-medium text-text-error-primary sm:px-5">
                {selectedItem.ticket_errors?.map((error) => <li key={error} className="wrap-anywhere">{error}</li>)}
              </ul>
            )}

            {!selectedDraft && selectedItem.gate === "rewind_required" && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-status-yellow-background px-3 py-2.5 text-body-regular text-status-yellow-text sm:px-5">
                <span>
                  Upstream rewind requested → <strong>{selectedItem.rewind_target}</strong>
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="small"
                    onClick={async () => {
                      const target = selectedItem.rewind_target;
                      await triggerAction("rewind-resolve", { apply: true });
                      if (target) {
                        selectWorkTab(tabForStage(target), { ...selectedItem, stage: target, gate: "pending", rewind_target: null }, null);
                      }
                    }}
                  >
                    Approve &amp; Rewind
                  </Button>
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => triggerAction("rewind-resolve", { apply: false })}
                  >
                    Override
                  </Button>
                </div>
              </div>
            )}

            <div className={cx("grid min-h-0 flex-1 grid-cols-1", agentPanelOpen && !agentPanelExpanded && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]")}>
              <Tabs
                selectedKey={workTab}
                onSelectionChange={(key) => selectWorkTab(key as WorkTab)}
                keyboardActivation="manual"
                className={cx(
                  "min-h-0 min-w-0 gap-0 bg-background-primary-default",
                  agentPanelOpen && agentPanelExpanded ? "hidden" : "lg:flex",
                  agentPanelOpen && !agentPanelExpanded && "hidden lg:border-e lg:border-separator-border"
                )}
              >
                <div className="shrink-0">
                  <TabList wrap aria-label="Work stages" className="gap-0 px-1">
                    {([
                      { id: "overview", label: "Overview" },
                      { id: "inquiry", label: "Inquiry" },
                      { id: "brief", label: selectedItem.type === "ISSUE" && selectedItem.stage === "triage" ? "Triage & Brief" : "Brief" },
                      { id: "spec", label: "Specification" },
                      { id: "design", label: "Design" },
                      { id: "tasks", label: `Tasks (${selectedItem.tickets.length})` },
                      { id: "verify", label: "Verify" },
                    ] satisfies { id: WorkTab; label: string }[]).filter(({ id }) => !selectedDraft || id === "overview" || id === "inquiry").map(({ id, label }) => {
                      const disabled = isTabDisabled(selectedItem, id);
                      const skipped = isTabSkipped(selectedItem, id);
                      const completed = !selectedDraft && !disabled && isTabCompleted(selectedItem, id);
                      const current = tabForStage(selectedItem.stage) === id;
                      return (
                        <Tab
                          key={id}
                          id={id}
                          isDisabled={disabled}
                          onClick={() => {
                            if (id === "brief" && workTab === "brief" && activeFile !== "brief.md") {
                              selectWorkTab("brief");
                            }
                          }}
                          className="min-h-11 shrink-0 border-b-2 border-transparent px-2 data-selected:border-accent-600 focus-visible:ring-inset"
                        >
                          {completed && <RiCheckLine aria-hidden className="size-3.5 text-notification-success-foreground" />}
                          {!completed && current && <span aria-hidden className="size-1.5 rounded-full bg-accent-500" />}
                          {label}
                          {skipped && <span className="text-caption-2-medium text-text-tertiary">Skipped</span>}
                          {disabled && !skipped && <RiLockLine aria-hidden className="size-3 text-text-tertiary" />}
                          {current && <span className="sr-only">, current stage</span>}
                        </Tab>
                      );
                    })}
                  </TabList>
                </div>

                <TabPanel key={workTab} id={workTab} className="relative flex min-h-0 min-w-0 flex-1 flex-col focus-visible:ring-inset">
                {workTab !== "overview" && (workTab !== "tasks" || (workTickets.length > 0 && (Boolean(selectedTask) || showStageSessionsInToolbar))) && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-3 py-2">
                    {workTab === "tasks" ? (
                      selectedTask ? (
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Button
                            variant="ghost"
                            size="small"
                            leadingIcon={RiArrowLeftLine}
                            aria-label="Back to task list"
                            onClick={() => {
                              setSelectedTicketFile(null);
                              setStageVisit((v) => v + 1);
                              setArtifactMode("hybrid");
                              setRawEditing(false);
                            }}
                          >
                            Tasks
                          </Button>
                          <span aria-hidden className="text-text-tertiary">/</span>
                          <span className="truncate font-mono text-caption-2-medium text-text-secondary">
                            {selectedTask.id}
                          </span>
                        </div>
                      ) : (
                        <span className="truncate font-mono text-caption-2-medium text-text-tertiary">
                          {workTickets.length} {workTickets.length === 1 ? "task" : "tasks"}
                        </span>
                      )
                    ) : workTab === "brief" && activeFile.startsWith("evidence/") ? (
                      <nav aria-label="Brief breadcrumb" className="flex min-w-0 items-center gap-1.5 font-mono text-caption-2-medium">
                        <button
                          type="button"
                          onClick={() => selectWorkTab("brief")}
                          className="cursor-pointer rounded px-1 py-0.5 text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-border-focus-ring"
                        >
                          brief.md
                        </button>
                        <span aria-hidden className="text-text-tertiary">&gt;</span>
                        <span className="truncate text-text-primary">{activeFile.replace(/^evidence\//, "")}</span>
                      </nav>
                    ) : (
                      <span className="truncate font-mono text-caption-2-medium text-text-tertiary">{activeFile}</span>
                    )}
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {(workTab === "spec" || workTab === "design") && artifactMode === "hybrid" && (
                        <>
                          <PopoverTrigger>
                            <Button variant="secondary" size="small" leadingIcon={RiListCheck2}>
                              Outline
                            </Button>
                            <Popover placement="bottom end" className="w-68" aria-label="Document outline">
                              {({ close }) => {
                                const headings = extractMarkdownHeadings(fileContent, true);
                                return (
                                  <>
                                    <PopoverHeader title="Outline" />
                                    <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
                                      {headings.length === 0 ? (
                                        <div className="py-2 text-caption-1-regular text-text-tertiary">
                                          No headings in document
                                        </div>
                                      ) : (
                                        headings.map((h) => (
                                          <button
                                            key={h.index}
                                            type="button"
                                            onClick={() => {
                                              document
                                                .getElementById(`md-heading-${h.index}`)
                                                ?.scrollIntoView({ behavior: "smooth", block: "start" });
                                              close();
                                            }}
                                            className={cx(
                                              "w-full text-left truncate rounded-lg px-2 py-1.5 text-caption-1-medium text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary cursor-pointer",
                                              h.level === 3 && "pl-5 text-caption-2-medium"
                                            )}
                                          >
                                            {h.text}
                                          </button>
                                        ))
                                      )}
                                    </div>
                                  </>
                                );
                              }}
                            </Popover>
                          </PopoverTrigger>

                          <SearchField
                            size="small"
                            shape="rounded"
                            aria-label="Search in document"
                            placeholder="Search in document"
                            value={docSearchQuery}
                            onChange={setDocSearchQuery}
                            className="w-36 max-w-full sm:w-44"
                          />
                        </>
                      )}

                      {(workTab === "tasks" && selectedTask ? true : showStageSessionsInToolbar) && (
                        <Button
                          variant="secondary"
                          size="small"
                          leadingIcon={RiHistoryLine}
                          onClick={() =>
                            showAgentHistory(
                              workTab === "tasks" && selectedTask
                                ? { kind: "ticket", file: selectedTask.file }
                                : { kind: "stage" }
                            )
                          }
                        >
                          {workTab === "tasks" && selectedTask ? "Task sessions" : "Stage sessions"}
                        </Button>
                      )}
                      {(workTab !== "tasks" || selectedTask) && (
                        <ButtonGroup size="small">
                          <ButtonGroupItem
                            size="small"
                            iconOnly
                            selected={artifactMode === "hybrid"}
                            leadingIcon={RiEyeLine}
                            aria-label="App View"
                            title="App View"
                            onClick={() => {
                              setArtifactMode("hybrid");
                              setRawEditing(false);
                            }}
                          />
                          <ButtonGroupItem
                            size="small"
                            iconOnly
                            selected={artifactMode === "raw"}
                            leadingIcon={RiCodeSSlashLine}
                            aria-label="Raw Markdown"
                            title="Raw Markdown"
                            onClick={() => {
                              setArtifactMode("raw");
                            }}
                          />
                        </ButtonGroup>
                      )}
                      {workTab === "inquiry" && selectedItem.github_linked && (
                        <Button
                          variant="secondary"
                          size="small"
                          leadingIcon={RiRefreshLine}
                          iconOnly
                          aria-label="Refresh inquiry from GitHub"
                          title="Refresh inquiry from GitHub"
                          aria-busy={githubIssueRefreshing}
                          disabled={githubIssueRefreshing || rawEditing}
                          onClick={() => void refreshGithubIssue()}
                        />
                      )}
                    </div>
                  </div>
                )}

                {parityWarnings.length > 0 && (
                  <div className="border-b border-separator-border bg-status-yellow-background px-4 py-2 text-caption-1-medium text-status-yellow-text">
                    <strong>Parity Check:</strong> {parityWarnings.join(" · ")}
                  </div>
                )}
                {artifactStatus === "error" && workTab !== "overview" && (Boolean(fileContent.trim()) || (workTab !== "brief" && workTab !== "spec" && workTab !== "design" && workTab !== "verify")) && (
                  <div role="alert" className="border-b border-notification-error-background bg-notification-error-background/15 px-4 py-2 text-caption-1-medium text-text-error-primary">
                    {artifactError || "Could not refresh artifact. Showing last loaded content."}
                  </div>
                )}

                {/* Main Scrollable Content */}
                {workTab === "overview" && readmeView ? (
                  <div className="flex-1 min-h-0 overflow-y-auto p-5 pb-5 flex flex-col gap-4">
                    <div className="rounded-2xl border border-separator-border bg-background-secondary-default p-4 flex flex-col gap-2">
                      <span className="brief-card-label">Summary</span>
                      {readmeView.description || readmeView.explanation ? (
                        <RichMarkdown
                          content={[readmeView.description, readmeView.explanation].filter(Boolean).join("\n\n")}
                          theme={theme}
                        />
                      ) : (
                        <div className="rich-md-empty">
                          Summary will be populated once Brief / Triage completes.
                        </div>
                      )}
                    </div>

                    {!selectedDraft && <div className="rounded-2xl border border-separator-border bg-background-secondary-default p-4 flex flex-col gap-2.5">
                      <span className="brief-card-label">Artifacts</span>
                      <div className="flex flex-col gap-1.5">
                        {readmeView.artifact_index.map((line, i) => {
                          const parsed = parseArtifactLine(line);
                          const targetTab: WorkTab | null =
                            parsed.file === "inquiry.md"
                              ? "inquiry"
                              : parsed.file === "brief.md"
                                ? "brief"
                                : parsed.file === "spec.md"
                                  ? "spec"
                                  : parsed.file === "design.md"
                                    ? "design"
                                    : parsed.file === "tickets/"
                                      ? "tasks"
                                      : null;
                          const canOpen = targetTab !== null && !isTabDisabled(selectedItem, targetTab);
                          return (
                            <button type="button" disabled={!canOpen}
                              key={i}
                              onClick={() => {
                                if (canOpen && targetTab) selectWorkTab(targetTab);
                              }}
                              className={cx(
                                "flex items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-body-regular",
                                canOpen && "cursor-pointer hover:border-accent-400"
                              )}
                            >
                              <span className="flex items-center gap-2 font-mono text-caption-1-semibold text-text-primary">
                                <span
                                  className={cx(
                                    "inline-flex size-5 items-center justify-center rounded-md text-caption-2-medium",
                                    parsed.kind === "done"
                                      ? "bg-notification-success-background text-notification-success-foreground"
                                      : parsed.kind === "warn"
                                        ? "bg-status-yellow-background text-status-yellow-text"
                                        : "bg-background-secondary-default text-text-tertiary"
                                  )}
                                >
                                  {parsed.icon}
                                </span>
                                <span>{parsed.file.replace(/\.md$/, "").replace(/\/$/, "")}</span>
                              </span>
                              <span className="block text-caption-1-medium text-text-secondary">{parsed.status}</span>
                            </button>
                          );
                        })}
                        {evidenceFiles.map((file) => (
                          <button
                            type="button"
                            key={file}
                            onClick={() => openEvidenceFile(file)}
                            className="flex items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-body-regular cursor-pointer hover:border-accent-400"
                          >
                            <span className="flex items-center gap-2 font-mono text-caption-1-semibold text-text-primary">
                              <span className="inline-flex size-5 items-center justify-center rounded-md bg-notification-success-background text-caption-2-medium text-notification-success-foreground">
                                ✓
                              </span>
                              <span>{file}</span>
                            </span>
                            <span className="block text-caption-1-medium text-text-secondary">Evidence</span>
                          </button>
                        ))}
                        {extraArtifactFiles.map((file) => (
                          <button
                            type="button"
                            key={file}
                            onClick={() => openEvidenceFile(file)}
                            className="flex items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-body-regular cursor-pointer hover:border-accent-400"
                          >
                            <span className="flex items-center gap-2 font-mono text-caption-1-semibold text-text-primary truncate">
                              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-notification-success-background text-caption-2-medium text-notification-success-foreground">
                                ✓
                              </span>
                              <span className="truncate">{file}</span>
                            </span>
                            <span className="ml-2 shrink-0 block text-caption-1-medium text-text-secondary">Output</span>
                          </button>
                        ))}
                      </div>
                    </div>}

                    {(selectedItem.attachments?.length ?? 0) > 0 && (
                      <div className="rounded-2xl border border-separator-border bg-background-secondary-default p-4 flex flex-col gap-2.5">
                        <span className="brief-card-label">Support Files</span>
                        <div className="flex flex-col gap-1.5">
                          {(selectedItem.attachments ?? []).map((att) => {
                            const attUrl = `/api/work-items/${encodeURIComponent(selectedItem.id)}/attachments/${encodeURIComponent(att.filename)}?workspace=${encodeURIComponent(selectedItem.workspace ?? activeWs)}`;
                            return (
                              <a
                                key={att.filename}
                                href={attUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-body-regular hover:border-accent-400"
                              >
                                <span className="truncate font-mono text-caption-1-semibold text-text-primary">
                                  {att.filename}
                                </span>
                                <span className="shrink-0 text-caption-1-medium text-text-secondary">
                                  {formatBytes(att.size)}
                                </span>
                              </a>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="rounded-2xl border border-separator-border bg-background-secondary-default p-4 flex flex-col gap-2">
                      <span className="brief-card-label">Change Log</span>
                      <div className="flex flex-col gap-1.5">
                        {readmeView.revision_log.map((line, i) => {
                          const rev = parseRevisionLine(line);
                          return (
                            <div
                              key={i}
                              className="flex items-baseline gap-2.5 rounded-lg bg-background-primary-default px-3 py-1.5 text-caption-1-regular"
                            >
                              {rev.time && (
                                <span className="font-mono text-caption-2-medium text-text-tertiary whitespace-nowrap">
                                  {rev.time}
                                </span>
                              )}
                              {rev.tag && (
                                <span className="rounded bg-background-secondary-default px-1.5 py-0.5 font-mono text-caption-2-medium text-text-primary whitespace-nowrap">
                                  {rev.tag}
                                </span>
                              )}
                              <span className="text-text-primary">{rev.message}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : workTab === "tasks" && artifactMode === "hybrid" ? (
                  selectedTask ? (
                    <section
                      key={`${selectedTask.workspace ?? ""}\0${selectedTask.parent_id}/${selectedTask.file}`}
                      aria-label="Task content"
                      tabIndex={0}
                      className="min-h-0 flex-1 overflow-y-auto px-4 py-5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring sm:px-6"
                    >
                      <article className="mx-auto max-w-3xl">
                        <header className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-separator-border pb-4">
                          <div className="min-w-0 flex-1 basis-64">
                            <div className="mb-1.5 flex flex-wrap items-center gap-2">
                              {selectedTask.exec_state && selectedTask.exec_state !== "idle" && (
                                <span className="font-mono text-caption-1-medium text-text-secondary">
                                  {selectedTask.status.replaceAll("_", " ")}
                                </span>
                              )}
                              {renderTicketStateBadge(selectedTask, workTickets)}
                            </div>
                            <h3 className="wrap-anywhere text-title-3-semibold text-text-primary">{selectedTask.title}</h3>
                            <p className="mt-2 wrap-anywhere font-mono text-caption-1-regular text-text-secondary">
                              {selectedTask.target_repo} · {selectedTask.target_paths.join(", ") || "all paths"}
                            </p>
                            {selectedTask.depends_on && selectedTask.depends_on.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                <span className="text-caption-2-medium text-text-tertiary">Depends on:</span>
                                {selectedTask.depends_on.map((depId) => {
                                  const depTask = workTickets.find((t) => t.id === depId);
                                  const satisfied =
                                    depTask?.exec_state === "merged" ||
                                    depTask?.status === "verification" ||
                                    depTask?.status === "done";
                                  return (
                                    <button
                                      key={depId}
                                      type="button"
                                      onClick={() => {
                                        if (!depTask) return;
                                        setSelectedTicketFile(depTask.file);
                                        setStageVisit((v) => v + 1);
                                        setArtifactMode("hybrid");
                                        setRawEditing(false);
                                        void loadArtifact(depTask.workspace ?? selectedItem.workspace ?? activeWs, depTask.parent_id, `tickets/${depTask.file}`);
                                      }}
                                      disabled={!depTask}
                                      className={cx(
                                        "inline-flex items-center gap-1 rounded-full border border-separator-border px-2 py-0.5 font-mono text-caption-2-medium",
                                        satisfied
                                          ? "bg-notification-success-background text-notification-success-foreground"
                                          : "bg-status-yellow-background text-status-yellow-text",
                                        depTask && "cursor-pointer hover:border-accent-400"
                                      )}
                                    >
                                      {depId}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {!selectedItem.archived && selectedTask.session_id && (
                              <Button
                                variant="secondary"
                                size="small"
                                leadingIcon={RiTerminalBoxLine}
                                onClick={() => {
                                  const sid = selectedTask.session_id!;
                                  const sess = sessions.find((s) => s.id === sid);
                                  if (sess) {
                                    if (sess.status === "running") {
                                      attachPtySession(sess);
                                    } else {
                                      void inspectPastSession(sess);
                                    }
                                  } else {
                                    connectChatSocket(new URLSearchParams({
                                      workspace: selectedItem.workspace ?? activeWs,
                                      item: selectedItem.id,
                                      attach: sid,
                                    }));
                                  }
                                }}
                              >
                                Live Agent Session
                              </Button>
                            )}
                            {!selectedItem.archived &&
                              selectedTask.status === "in_progress" &&
                              (!selectedTask.exec_state || selectedTask.exec_state === "idle") &&
                              !selectedTask.work_branch && (
                                <Button variant="secondary" size="small" leadingIcon={RiTerminalBoxLine}
                                  onClick={() => chooseAgent({ kind: "ticket", file: selectedTask.file })}
                                >
                                  Work with agent
                                </Button>
                              )}
                            {!selectedItem.archived && selectedTask.status === "verification" && (
                              <>
                                <Button
                                  variant="secondary"
                                  size="small"
                                  disabled={itemVerification?.status === "running"}
                                  onClick={() => void startVerification()}
                                >
                                  {itemVerification?.status === "running" ? "Verifying…" : "Run Verify"}
                                </Button>
                                <Button
                                  variant="secondary"
                                  size="small"
                                  onClick={() => setVerifyFailOpen((open) => !open)}
                                >
                                  Fail Verification
                                </Button>
                              </>
                            )}
                            {!selectedItem.archived &&
                              selectedTask.status === "in_progress" &&
                              (selectedTask.exec_state === "interrupted" ||
                                selectedTask.exec_state === "failed" ||
                                (selectedTask.exec_state === "awaiting_review" && selectedTask.has_worktree === false)) && (
                                <Button
                                  variant="primary"
                                  size="small"
                                  onClick={() => void resumeInterruptedTask(selectedItem.id, selectedTask.file)}
                                >
                                  Resume Task
                                </Button>
                              )}
                            {taskAction &&
                              !(selectedItem.sequence_active && taskAction.status === "in_progress") &&
                              !(taskAction.status === "verification" && Boolean(selectedTask.work_branch)) && (
                              <Button
                                variant="primary"
                                size="small"
                                onClick={() => transitionTicketStatus(selectedTask.file, taskAction.status)}
                              >
                                {taskAction.label}
                              </Button>
                            )}
                          </div>
                        </header>
                        {!selectedItem.archived && selectedTask.status === "verification" && verifyFailOpen && (
                          <div className="mb-4 flex flex-col gap-3 rounded-xl border border-notification-error-background bg-notification-error-background/15 p-3.5">
                            <p className="text-caption-1-semibold text-text-error-primary">
                              Report Verification Failure
                            </p>
                            <Textarea
                              aria-label="Verification failure details"
                              placeholder="Describe what failed verification or what needs to be redesigned…"
                              rows={3}
                              value={verifyFailReason}
                              isDisabled={verifyFailBusy}
                              onChange={(value) => setVerifyFailReason(value)}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <Button
                                variant="primary"
                                size="small"
                                disabled={verifyFailBusy || !verifyFailReason.trim()}
                                onClick={() => void submitFailVerification(selectedItem.id, selectedTask.file)}
                              >
                                {verifyFailBusy ? "Submitting…" : "Re-implement Task"}
                              </Button>
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  aria-label="Rewind target stage"
                                  value={verifyRewindStage}
                                  disabled={verifyFailBusy}
                                  onChange={(e) => setVerifyRewindStage(e.target.value as Stage)}
                                  className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                >
                                  <option value="design">Redesign (design)</option>
                                  <option value="spec">Re-spec (spec)</option>
                                  <option value="brief">Re-brief (brief)</option>
                                  <option value="tickets">Re-slice (tickets)</option>
                                </select>
                                <Button
                                  variant="secondary"
                                  size="small"
                                  disabled={verifyFailBusy || !verifyFailReason.trim()}
                                  onClick={() => void submitRewindRequest(selectedItem.id)}
                                >
                                  Request Redesign
                                </Button>
                              </div>
                            </div>
                          </div>
                        )}
                        {!selectedItem.archived && selectedTask.status === "ready" ? (
                          <div className="mb-4 flex flex-col gap-3 rounded-xl border border-separator-border bg-background-secondary-default p-3.5">
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                                Priority
                                <select
                                  value={selectedTask.priority ?? "medium"}
                                  onChange={(e) => void updateTicketMeta(selectedTask.file, { priority: e.target.value as TicketPriority })}
                                  className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                >
                                  <option value="urgent">Urgent</option>
                                  <option value="high">High</option>
                                  <option value="medium">Medium</option>
                                  <option value="low">Low</option>
                                </select>
                              </label>
                              <label className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                                Severity
                                <select
                                  value={selectedTask.severity ?? "minor"}
                                  onChange={(e) => void updateTicketMeta(selectedTask.file, { severity: e.target.value as TicketSeverity })}
                                  className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                >
                                  <option value="critical">Critical</option>
                                  <option value="major">Major</option>
                                  <option value="minor">Minor</option>
                                  <option value="trivial">Trivial</option>
                                </select>
                              </label>
                              <label className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                                Order
                                <input
                                  key={`order-${selectedTask.file}-${selectedTask.order ?? 0}`}
                                  type="number"
                                  min={0}
                                  defaultValue={selectedTask.order ?? 0}
                                  onBlur={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    if (!Number.isNaN(val) && val !== (selectedTask.order ?? 0)) {
                                      void updateTicketMeta(selectedTask.file, { order: val });
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                                  }}
                                  className="h-8 w-16 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                />
                              </label>
                              <div className="ms-auto flex items-center gap-2">
                                <span className="text-caption-1-medium text-text-secondary">Auto-work</span>
                                <Switch
                                  aria-label="Toggle auto-work for this task"
                                  isSelected={selectedTask.auto_work ?? true}
                                  onChange={(checked) => void updateTicketMeta(selectedTask.file, { auto_work: checked })}
                                />
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 border-t border-separator-border pt-2.5">
                              <label className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                                Agent
                                <select
                                  value={selectedTask.agent_config?.mode ?? "default"}
                                  onChange={(e) => {
                                    const mode = e.target.value as TaskAgentMode;
                                    void updateTicketMeta(selectedTask.file, {
                                      agent_config: {
                                        mode,
                                        agent: mode === "custom" ? (selectedTask.agent_config?.agent || "claude") : null,
                                        model: mode === "custom" ? (selectedTask.agent_config?.model ?? null) : null,
                                        thinking_level: mode === "custom" ? (selectedTask.agent_config?.thinking_level ?? null) : null,
                                      },
                                    });
                                  }}
                                  className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                >
                                  <option value="default">Default (Workspace)</option>
                                  <option value="custom">Custom</option>
                                </select>
                              </label>
                              {selectedTask.agent_config?.mode === "custom" && (
                                <>
                                  <select
                                    aria-label="Custom agent runner"
                                    value={selectedTask.agent_config.agent ?? "claude"}
                                    onChange={(e) => void updateTicketMeta(selectedTask.file, {
                                      agent_config: { ...selectedTask.agent_config!, mode: "custom", agent: e.target.value },
                                    })}
                                    className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                  >
                                    <option value="claude">Claude</option>
                                    <option value="codex">Codex</option>
                                    <option value="agy">Antigravity</option>
                                    <option value="opencode">OpenCode</option>
                                    <option value="commandcode">Command Code</option>
                                  </select>
                                  <input
                                    key={`model-${selectedTask.file}-${selectedTask.agent_config.model ?? ""}`}
                                    type="text"
                                    placeholder="Model (optional)"
                                    defaultValue={selectedTask.agent_config.model ?? ""}
                                    onBlur={(e) => {
                                      const nextModel = e.target.value.trim() || null;
                                      if (nextModel !== (selectedTask.agent_config?.model ?? null)) {
                                        void updateTicketMeta(selectedTask.file, {
                                          agent_config: { ...selectedTask.agent_config!, mode: "custom", model: nextModel },
                                        });
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                                    }}
                                    className="h-8 w-36 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-regular text-text-primary outline-none focus:border-border-focus-ring"
                                  />
                                  <select
                                    aria-label="Custom thinking level"
                                    value={selectedTask.agent_config.thinking_level ?? ""}
                                    onChange={(e) => void updateTicketMeta(selectedTask.file, {
                                      agent_config: { ...selectedTask.agent_config!, mode: "custom", thinking_level: e.target.value || null },
                                    })}
                                    className="h-8 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-caption-1-medium text-text-primary outline-none focus:border-border-focus-ring"
                                  >
                                    <option value="">Default thinking</option>
                                    <option value="minimal">Minimal</option>
                                    <option value="low">Low</option>
                                    <option value="medium">Medium</option>
                                    <option value="high">High</option>
                                    <option value="xhigh">xHigh</option>
                                    <option value="max">Max</option>
                                    {selectedTask.agent_config.thinking_level &&
                                      !["minimal", "low", "medium", "high", "xhigh", "max"].includes(
                                        selectedTask.agent_config.thinking_level
                                      ) && (
                                        <option value={selectedTask.agent_config.thinking_level}>
                                          {selectedTask.agent_config.thinking_level}
                                        </option>
                                      )}
                                  </select>
                                </>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5 text-caption-1-medium text-text-secondary">
                            <span className="rounded-full border border-separator-border bg-background-primary-default px-2.5 py-0.5 capitalize text-text-primary">
                              Priority: {selectedTask.priority ?? "medium"}
                            </span>
                            <span className="rounded-full border border-separator-border bg-background-primary-default px-2.5 py-0.5 capitalize text-text-primary">
                              Severity: {selectedTask.severity ?? "minor"}
                            </span>
                            {selectedTask.order !== undefined && selectedTask.order !== null && (
                              <span className="rounded-full border border-separator-border bg-background-primary-default px-2.5 py-0.5 font-mono text-text-primary">
                                Order: {selectedTask.order}
                              </span>
                            )}
                            <span className="rounded-full border border-separator-border bg-background-primary-default px-2.5 py-0.5 text-text-primary">
                              Auto-work: {(selectedTask.auto_work ?? true) ? "On" : "Off"}
                            </span>
                            <span className="rounded-full border border-separator-border bg-background-primary-default px-2.5 py-0.5 text-text-primary">
                              Agent: {selectedTask.agent_config?.mode === "custom" ? (selectedTask.agent_config.agent || "custom") : "Default"}
                            </span>
                          </div>
                        )}
                        {!selectedItem.archived && selectedTask.status === "in_progress" && (
                          <TaskDiffReview
                            workspace={selectedItem.workspace ?? activeWs}
                            itemId={selectedItem.id}
                            ticketFile={selectedTask.file}
                            execState={selectedTask.exec_state}
                            hasWorktree={selectedTask.has_worktree}
                            lastError={selectedTask.last_error}
                            onUpdated={() => fetchItems().then(() => undefined)}
                          />
                        )}
                        <RichMarkdown content={fileContent} theme={theme} emptyMessage="This task has no written content." />
                      </article>
                    </section>
                  ) : (
                    <StageArtifactReveal
                      stage="tickets"
                      theme={theme}
                      visitKey={stageRevealKey}
                      generating={stageArtifactGenerating}
                      hasContent={workTickets.length > 0}
                      targetText={workTickets
                        .map((task) => `${task.id}  ${task.title}\n    ${task.target_repo}`)
                        .join("\n\n")}
                      emptyFallback={renderStageEmptyState("No tasks have been created yet.")}
                      contentClassName="flex flex-col overflow-hidden"
                    >
                      <TaskList
                        tickets={workTickets}
                        theme={theme}
                        renderState={(task) => renderTicketStateBadge(task, workTickets)}
                        onOpen={(task) => {
                          setSelectedTicketFile(task.file);
                          setStageVisit((v) => v + 1);
                          setArtifactMode("hybrid");
                          setRawEditing(false);
                          void loadArtifact(task.workspace ?? selectedItem.workspace ?? activeWs, task.parent_id, `tickets/${task.file}`);
                        }}
                      />
                    </StageArtifactReveal>
                  )
                ) : artifactMode === "raw" ? (
                  rawEditing ? (
                    <div className="flex flex-1 min-h-0">
                      <textarea
                        value={fileContent}
                        onChange={(e) => setFileContent(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== "Tab") return;
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart;
                          const end = el.selectionEnd;
                          if (e.shiftKey) {
                            const lineStart = fileContent.lastIndexOf("\n", start - 1) + 1;
                            const linePrefix = fileContent.slice(lineStart, start);
                            const removeLen = linePrefix.startsWith("  ") ? 2 : linePrefix.startsWith(" ") ? 1 : 0;
                            if (removeLen > 0) {
                              setFileContent(fileContent.slice(0, lineStart) + fileContent.slice(lineStart + removeLen));
                              requestAnimationFrame(() => {
                                el.selectionStart = Math.max(lineStart, start - removeLen);
                                el.selectionEnd = Math.max(lineStart, end - removeLen);
                              });
                            }
                          } else {
                            setFileContent(`${fileContent.slice(0, start)}  ${fileContent.slice(end)}`);
                            requestAnimationFrame(() => {
                              el.selectionStart = start + 2;
                              el.selectionEnd = start + 2;
                            });
                          }
                        }}
                        className="flex-1 w-full h-full resize-none border-none bg-background-primary-default p-5 pb-5 font-mono text-body-regular text-text-primary outline-none"
                      />
                    </div>
                  ) : (
                    <div tabIndex={0} aria-label="Raw Markdown source" role="region"
                    className="flex-1 min-h-0 overflow-auto p-3 focus-visible:outline-2 focus-visible:outline-border-focus-ring sm:p-5">
                      <pre className="m-0 rounded-2xl border border-separator-border bg-background-secondary-default p-4 font-mono text-caption-1-regular leading-relaxed text-text-primary whitespace-pre-wrap break-words">
                        <code>{fileContent || "(empty file)"}</code>
                      </pre>
                    </div>
                  )
                ) : workTab === "brief" ? (
                  activeFile.startsWith("evidence/") || extraArtifactFiles.includes(activeFile) ? (
                    <div className="stage-pane flex-1 min-h-0 overflow-y-auto p-5 pb-5">
                      <RichMarkdown
                        content={fileContent}
                        theme={theme}
                        stripLeadingH1={false}
                        emptyMessage="File is empty."
                        onSelectArtifact={openEvidenceFile}
                      />
                    </div>
                  ) : (
                    <StageArtifactReveal
                      stage={currentStage === "triage" ? "triage" : "brief"}
                      theme={theme}
                      visitKey={stageRevealKey}
                      generating={stageArtifactGenerating}
                      hasContent={Boolean(fileContent.trim()) || evidenceFiles.length > 0}
                      targetText={fileContent}
                      emptyFallback={renderStageEmptyState("No brief has been created yet.")}
                      contentClassName="p-5 pb-5"
                    >
                      <BriefView
                        content={fileContent}
                        theme={theme}
                        evidenceFiles={evidenceFiles}
                        onSelectArtifact={openEvidenceFile}
                      />
                    </StageArtifactReveal>
                  )
                ) : workTab === "verify" ? (
                  <div className="stage-pane flex-1 min-h-0 flex flex-col">
                    <div className="shrink-0 p-5 pb-0 flex flex-col gap-4">
                      <div className="flex items-center justify-between gap-4 rounded-2xl border border-separator-border bg-background-secondary-default p-4">
                        <div>
                          <div className="text-body-medium text-text-primary">Layer 1 Verification</div>
                          <div className="text-caption-1-regular text-text-secondary">
                            {selectedItem.archived
                              ? "Verification report captured before delivery."
                              : "Runs the workspace verification command and captures git diff into the report."}
                          </div>
                        </div>
                        {!selectedItem.archived && (
                          <div className="flex flex-wrap items-center gap-2">
                            {itemVerification && (
                              <Button variant="secondary" size="small" onClick={showVerificationOutput}>
                                View output
                              </Button>
                            )}
                            <Button
                              variant="primary"
                              size="small"
                              disabled={verificationRun?.status === "running"}
                              onClick={startVerification}
                            >
                              {itemVerification?.status === "running" ? "Layer 1 running…" : "Run Layer 1 Verify"}
                            </Button>
                          </div>
                        )}
                      </div>
                      {itemVerification?.status === "running" && fileContent.trim() && (
                        <p className="text-caption-1-semibold text-text-secondary">Previous verification report</p>
                      )}
                    </div>
                    <StageArtifactReveal
                      stage="verification"
                      theme={theme}
                      visitKey={stageRevealKey}
                      generating={stageArtifactGenerating}
                      hasContent={Boolean(fileContent.trim())}
                      targetText={fileContent}
                      emptyFallback={renderStageEmptyState("No verification report yet.")}
                      contentClassName="p-5 pb-5"
                    >
                      <RichMarkdown content={fileContent} theme={theme} />
                    </StageArtifactReveal>
                  </div>
                ) : workTab === "spec" || workTab === "design" ? (
                  <StageArtifactReveal
                    stage={workTab}
                    theme={theme}
                    visitKey={stageRevealKey}
                    generating={stageArtifactGenerating}
                    hasContent={Boolean(fileContent.trim())}
                    targetText={fileContent}
                    emptyFallback={renderStageEmptyState(
                      workTab === "spec" ? "No specification has been created yet." : "No design has been created yet.",
                    )}
                    contentClassName="p-5 pb-5"
                  >
                    <RichMarkdown
                      content={fileContent}
                      theme={theme}
                      idPrefix="md-heading"
                      searchQuery={docSearchQuery}
                      emptyMessage="No inquiry description recorded yet."
                      onSelectArtifact={openEvidenceFile}
                    />
                  </StageArtifactReveal>
                ) : (
                  <div className="stage-pane flex-1 min-h-0 overflow-y-auto p-5 pb-5">
                    <RichMarkdown
                      content={fileContent}
                      theme={theme}
                      emptyMessage="No inquiry description recorded yet."
                      onSelectArtifact={openEvidenceFile}
                    />
                  </div>
                )}

                {/* Floating Stage / Edit Pill */}
                {(() => {
                  const hasStageContent = (() => {
                    if (selectedItem.stage === "tickets" || selectedItem.stage === "dev") {
                      return selectedItem.tickets.length > 0;
                    }
                    if (
                      selectedItem.stage === "triage" ||
                      selectedItem.stage === "brief" ||
                      selectedItem.stage === "spec" ||
                      selectedItem.stage === "design" ||
                      selectedItem.stage === "verification"
                    ) {
                      return fileContent.trim().length > 0;
                    }
                    return false;
                  })();
                  const showStageAction =
                    !selectedDraft && selectedItem.stage !== "delivery" &&
                    workTab === tabForStage(selectedItem.stage) &&
                    hasStageContent;
                  const canEditCurrent =
                    !selectedItem.archived && workTab !== "overview" && (workTab !== "tasks" || Boolean(selectedTicketFile));
                  const showEditAction = artifactMode === "raw" && rawEditing && activeFile !== "README.md";
                  if (!selectedDraft && !showStageAction && !canEditCurrent && !savedFlash) return null;

                  const stageActionLabel = (): string => {
                    if (selectedItem.stage === "triage" || selectedItem.stage === "brief") return "Approve Brief & Advance →";
                    if (selectedItem.stage === "spec") return "Approve Spec & Advance →";
                    if (selectedItem.stage === "design") return "Approve Design & Advance →";
                    if (selectedItem.stage === "tickets") return "Approve Tasks & Start Dev →";
                    if (selectedItem.stage === "dev") return "Finish Dev & Verify →";
                    if (selectedItem.stage === "verification") return "Approve & Deliver →";
                    return "Advance →";
                  };

                  return (
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-separator-border bg-background-primary-default p-2">
                      <div>
                        {savedFlash && (
                          <span className="pointer-events-auto rounded-full bg-notification-success-background px-3 py-1 text-caption-1-semibold text-notification-success-foreground shadow-sm">
                            {savedFlash}
                          </span>
                        )}
                      </div>

                      {showEditAction ? (
                        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                          <Button
                            variant="secondary"
                            size="small"
                            onClick={() => {
                              setRawEditing(false);
                              loadArtifact(selectedItem.workspace ?? activeWs, selectedItem.id, activeFile);
                            }}
                          >
                            Cancel
                          </Button>
                          <Button variant="primary" size="small" onClick={saveArtifact}>
                            Save {activeFile}
                          </Button>
                        </div>
                      ) : (showStageAction || canEditCurrent || selectedDraft) && (
                        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                          {showStageAction &&
                            selectedItem.stage === "triage" &&
                            selectedItem.gate === "bypassed" && (
                              <Button variant="secondary" size="small" onClick={() => triggerAction("bypass")}>
                                Fast-Track →
                              </Button>
                            )}
                          {showStageAction && (
                            <Button
                              variant={selectedTask ? "secondary" : "primary"}
                              size="small"
                              disabled={selectedItem.gate === "rewind_required" || itemVerification?.status === "running"}
                              onClick={() => triggerAction("approve-advance")}
                            >
                              {stageActionLabel()}
                            </Button>
                          )}
                          {selectedDraft && (
                            <Button variant="primary" size="small" disabled={movingDraft} onClick={() => void moveDraftToPlanning()}>
                              {movingDraft ? "Moving…" : "Move to Planning"}
                            </Button>
                          )}
                          {canEditCurrent && (
                            <Button
                              variant="secondary"
                              size="small"
                              leadingIcon={RiEditLine}
                              onClick={() => {
                                setArtifactMode("raw");
                                setRawEditing(true);
                              }}
                            >
                              Edit
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
                </TabPanel>
              </Tabs>

              {!selectedDraft && agentPanelOpen && <section
                aria-labelledby="work-agent-panel-heading"
                className="@container/session flex min-h-0 min-w-0 flex-col bg-background-secondary-default"
              >
                <header className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border bg-background-primary-default px-3 py-2">
                  <h3 id="work-agent-panel-heading" ref={panelHeadingRef} tabIndex={-1} className="text-headline-medium text-text-primary outline-none">
                    {showVerification ? "Verification output" : "Working agent"}
                  </h3>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="small"
                      iconOnly
                      leadingIcon={agentPanelExpanded ? RiCollapseDiagonalLine : RiExpandDiagonalLine}
                      aria-label={agentPanelExpanded ? "Restore split view" : "Expand panel"}
                      title={agentPanelExpanded ? "Restore split view" : "Expand panel"}
                      className="hidden lg:inline-flex"
                      onClick={() => setAgentPanelExpanded((v) => !v)}
                    />
                    <CloseButton size="sm" aria-label={showVerification ? "Close verification output" : "Close agent panel"} onClick={closeAgentPanel} />
                  </div>
                </header>
                {showVerification && itemVerification && (
                  <VerificationConsole run={itemVerification} onBack={closeAgentPanel} />
                )}
                <div className={cx("flex min-h-0 flex-1 flex-col", showVerification && "hidden")}>
                {(() => {
                  const scopedSessions = sessions.filter((s) => {
                    if (agentScope.kind === "work") return !s.stage;
                    if (agentScope.kind === "ticket") {
                      const matchingTask = ticketCards.find(
                        (t) =>
                          (t.workspace ?? "") === (selectedItem.workspace ?? "") &&
                          t.parent_id === selectedItem.id &&
                          t.file === agentScope.file
                      );
                      return s.ticket === agentScope.file || (matchingTask ? s.ticket === matchingTask.id : false);
                    }
                    return s.stage === selectedItem.stage && !s.ticket;
                  });
                  const scopeLabel = agentScope.kind === "work" ? "Whole Work" : agentScope.kind === "ticket" ? "This Task" : "This Stage";
                  const canStartAgent = agentScope.kind !== "ticket" ||
                    (!selectedItem.archived && ticketCards.some((ticket) => (ticket.workspace ?? "") === (selectedItem.workspace ?? "") && ticket.parent_id === selectedItem.id && ticket.file === agentScope.file && ticket.status !== "done"));
                  const canOpenSession = (session: SessionRecord) =>
                    !selectedItem.archived || (!session.stage && !session.ticket);
                  const canReattachSession = (session: SessionRecord) =>
                    session.status === "running" && canOpenSession(session);
                  const activeSessions = sessions.filter(canReattachSession);
                  const baseSessions =
                    sessionReopenFilter === "stage"
                      ? scopedSessions
                      : sessionReopenFilter === "active"
                        ? activeSessions
                        : sessions;
                  const sq = sessionSearchQuery.trim().toLowerCase();
                  const visibleSessions = sq
                    ? baseSessions.filter(
                        (s) =>
                          s.id.toLowerCase().includes(sq) ||
                          sessionScopeLabel(s).toLowerCase().includes(sq) ||
                          s.runner.toLowerCase().includes(sq)
                      )
                    : baseSessions;
                  const canResumeSession = (session: SessionRecord) =>
                    session.status === "closed" && canOpenSession(session) &&
                    (!session.ticket || ticketCards.some((ticket) =>
                      (ticket.workspace ?? "") === (selectedItem.workspace ?? "") &&
                      ticket.parent_id === selectedItem.id &&
                      (ticket.file === session.ticket || ticket.id === session.ticket) &&
                      (ticket.status === "in_progress" || ticket.status === "verification")
                    ));
                  const inspectedSess =
                    selectedSessionId === "live"
                      ? sessions.find((s) => s.id === liveSessionId)
                      : selectedSessionId !== "home"
                        ? sessions.find((s) => s.id === selectedSessionId)
                        : undefined;
                  const chatConnecting = chatConnectionState === "connecting" || chatConnectionState === "reconnecting";
                  const chatStatus = chatConnectionState === "idle"
                    ? inspectedSess?.status === "closed" ? "closed" : "disconnected"
                    : chatConnectionState;
                  const chatSuggestions: AgentChatSuggestion[] = (() => {
                    const isTicketSession = inspectedSess
                      ? Boolean(inspectedSess.ticket)
                      : agentScope.kind === "ticket";
                    if (isTicketSession) {
                      return [{ label: "Implement task", prompt: "Implement this task." }];
                    }
                    const suggestStage = inspectedSess
                      ? inspectedSess.stage
                      : agentScope.kind === "stage"
                        ? selectedItem.stage
                        : null;
                    return suggestStage ? stageSuggestions(suggestStage) : [];
                  })();

                  if (selectedSessionId === "home") {
                    return (
                      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-5">
                        <div className="flex min-w-0 flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h4 className="text-body-medium text-text-primary">Session history</h4>
                            <SearchField
                              size="small"
                              shape="rounded"
                              aria-label="Search sessions"
                              placeholder="Search sessions..."
                              value={sessionSearchQuery}
                              onChange={setSessionSearchQuery}
                              className="w-48 max-w-full"
                            />
                          </div>

                          <div>
                            <ButtonGroup size="small" aria-label="Filter session history" className="max-w-full flex-wrap">
                              <ButtonGroupItem
                                size="small"
                                selected={sessionReopenFilter === "stage"}
                                onClick={() => setSessionReopenFilter("stage")}
                              >
                                {scopeLabel} ({scopedSessions.length})
                              </ButtonGroupItem>
                              <ButtonGroupItem
                                size="small"
                                selected={sessionReopenFilter === "all"}
                                onClick={() => setSessionReopenFilter("all")}
                              >
                                All ({sessions.length})
                              </ButtonGroupItem>
                              <ButtonGroupItem
                                size="small"
                                selected={sessionReopenFilter === "active"}
                                onClick={() => setSessionReopenFilter("active")}
                              >
                                Active ({activeSessions.length})
                              </ButtonGroupItem>
                            </ButtonGroup>
                          </div>

                          {visibleSessions.length === 0 ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-separator-border bg-background-secondary-default px-3.5 py-3 text-caption-1-regular text-text-tertiary">
                              <span>
                                {sessionReopenFilter === "stage"
                                  ? "No sessions for this scope yet."
                                  : sessionReopenFilter === "active"
                                    ? "No active sessions running."
                                    : "No matching sessions found."}
                              </span>
                              {sessionReopenFilter === "stage" && sessions.length > 0 && (
                                <Button variant="secondary" size="small" onClick={() => setSessionReopenFilter("all")}>
                                  Show all ({sessions.length})
                                </Button>
                              )}
                            </div>
                          ) : (
                            <div className="max-h-56 overflow-y-auto rounded-xl border border-separator-border bg-background-secondary-default divide-y divide-separator-border">
                              {visibleSessions.map((s) => (
                                <div key={s.id} className="flex items-center">
                                  <button type="button" aria-label={`${canReattachSession(s) ? "Reattach to" : "View logs for"} ${agentLabel(s.runner)} session ${s.id}`}
                                    onClick={() => {
                                      if (canReattachSession(s)) attachPtySession(s);
                                      else inspectPastSession(s);
                                    }}
                                    className={cx("flex min-w-0 flex-1 items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-accent-50/40 transition-colors", actionFocus)}
                                  >
                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                                      <span
                                        className={cx(
                                          "size-2 rounded-full shrink-0",
                                          s.status === "running"
                                            ? "bg-notification-success-foreground"
                                            : "bg-text-tertiary"
                                        )}
                                      />
                                      <span className="block font-mono text-caption-1-semibold text-text-primary">
                                        {s.id}
                                      </span>
                                      <span className="block rounded bg-background-primary-default border border-separator-border px-1.5 py-0.5 font-mono text-caption-2-medium text-text-secondary">
                                        {sessionScopeLabel(s)}
                                      </span>
                                      <span className="block font-mono text-caption-2-medium text-text-tertiary truncate">
                                        {s.created_at}
                                      </span>
                                    </span>
                                    <span className="flex items-end gap-1.5 shrink-0 flex-col @min-[27rem]/session:flex-row @min-[27rem]/session:items-center">
                                      <span className="inline-flex items-center gap-1 text-caption-1-medium text-text-secondary">
                                        <AgentIcon runner={s.runner} size={14} />
                                        <span>{agentLabel(s.runner)}</span>
                                      </span>
                                      <span className="block rounded-md border border-separator-border bg-background-primary-default px-2 py-0.5 text-caption-2-medium text-accent-600">
                                        {canReattachSession(s) ? "Reattach →" : "View Logs"}
                                      </span>
                                    </span>
                                  </button>
                                  {canResumeSession(s) && (
                                    <Button
                                      variant="secondary"
                                      size="xs"
                                      className="me-2 shrink-0"
                                      aria-label={`Resume session ${s.id}`}
                                      onClick={() => resumeSession(s)}
                                    >
                                      Resume
                                    </Button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {canStartAgent && (
                          <Button
                            variant="secondary"
                            size="small"
                            leadingIcon={RiAddLine}
                            className="self-start"
                            aria-haspopup="dialog"
                            onClick={() => chooseAgent(agentScope)}
                          >
                            New session
                          </Button>
                        )}

                        {manifest && agentScope.kind === "stage" && (
                          <div className="flex min-w-0 flex-col gap-3 border-t border-separator-border pt-4">
                            <span className="brief-card-label">Stage Context Scope</span>
                            <div className="grid grid-cols-2 gap-3.5">
                              <div className="flex flex-col gap-2">
                                <span className="inline-flex items-center gap-1.5 text-caption-1-semibold text-notification-success-foreground">
                                  <RiEyeLine className="size-3.5" />
                                  Visible to Agent
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {manifest.mounted_files.map((f) => (
                                    <button
                                      key={f}
                                      type="button"
                                      onClick={() => openMountedFile(f)}
                                      className="rounded-md border border-separator-border bg-notification-success-background px-2 py-1 font-mono text-caption-2-medium text-notification-success-foreground hover:opacity-85 cursor-pointer"
                                    >
                                      {f.split("/").slice(-2).join("/")}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="flex flex-col gap-2">
                                <span className="inline-flex items-center gap-1.5 text-caption-1-semibold text-text-tertiary">
                                  <RiEyeOffLine className="size-3.5" />
                                  Isolated / Restricted
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {manifest.excluded_contexts.map((ex) => (
                                    <span
                                      key={ex}
                                      className="rounded-md border border-separator-border bg-background-secondary-default px-2 py-1 font-mono text-caption-2-medium text-text-secondary"
                                    >
                                      {ex}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </div>
                            <div className="text-caption-2-medium text-text-tertiary">
                              Click mounted files to inspect context scope
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <>
                      <div role="group" aria-label="Session controls" className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-separator-border bg-background-primary-default px-3 py-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Button
                            variant="ghost"
                            size="small"
                            leadingIcon={RiArrowLeftLine}
                            aria-label="Back to sessions"
                            title="Back to sessions"
                            className="min-h-8 min-w-8 shrink-0 justify-center px-1.5"
                            onClick={() => {
                              detachPtySocket();
                              setSelectedSessionId("home");
                            }}
                          >
                            <span className="hidden @min-[34rem]/session:inline">Sessions</span>
                          </Button>
                          <Select
                            size="sm"
                            aria-label="Switch session"
                            selectedKey={inspectedSess?.id ?? null}
                            placeholder="Current session"
                            isDisabled={sessions.length === 0}
                            className="min-w-0"
                            triggerClassName="min-h-8"
                            renderValue={() => (
                              <span className="flex min-w-0 items-center gap-1.5">
                                {inspectedSess && <AgentIcon runner={inspectedSess.runner} size={13} />}
                                <span className="truncate font-mono">{inspectedSess?.id ?? "Current session"}</span>
                                {inspectedSess && (
                                  <span className="hidden text-text-secondary @min-[34rem]/session:inline">{sessionScopeLabel(inspectedSess)}</span>
                                )}
                              </span>
                            )}
                            onSelectionChange={(k) => {
                              const found = sessions.find((x) => x.id === String(k));
                              if (!found) return;
                              if (canReattachSession(found)) attachPtySession(found);
                              else inspectPastSession(found);
                            }}
                          >
                            {sessions.map((s) => (
                              <SelectItem key={s.id} id={s.id} textValue={`${s.id} ${sessionScopeLabel(s)}`}>
                                <span className="inline-flex items-center gap-2">
                                  <AgentIcon runner={s.runner} size={13} />
                                  <span className="font-mono">{s.id}</span>
                                  <span className="text-text-tertiary">{sessionScopeLabel(s)}</span>
                                </span>
                              </SelectItem>
                            ))}
                          </Select>
                        </div>

                        <div className="flex min-w-0 items-center gap-1.5">
                          {manifest && agentScope.kind === "stage" &&
                            (!inspectedSess || (inspectedSess.stage === selectedItem.stage && !inspectedSess.ticket)) && (
                            <PopoverTrigger>
                              <Button
                                variant="ghost"
                                size="small"
                                leadingIcon={RiShieldCheckLine}
                                aria-label={`Stage context scope, ${manifest.mounted_files.length} mounted files`}
                                title="Stage context scope"
                                className="min-h-8 min-w-8 shrink-0 justify-center px-1.5"
                              >
                                <span className="hidden @min-[40rem]/session:inline">Scope</span>
                              </Button>
                              <Popover placement="bottom end" className="w-72 max-w-[calc(100vw-2rem)]" aria-label="Stage context scope">
                                {({ close }) => (
                                  <>
                                    <PopoverHeader title="Stage Context Scope" description="Click mounted files to inspect" />
                                    <div className="flex flex-col gap-1.5">
                                      <span className="text-caption-1-semibold text-notification-success-foreground">
                                        Visible to Agent
                                      </span>
                                      <div className="flex flex-wrap gap-1.5">
                                        {manifest.mounted_files.map((f) => (
                                          <button
                                            key={f}
                                            type="button"
                                            onClick={() => {
                                              openMountedFile(f);
                                              close();
                                            }}
                                            className="rounded-md bg-notification-success-background px-2 py-0.5 font-mono text-caption-2-medium text-notification-success-foreground cursor-pointer"
                                          >
                                            {f.split("/").slice(-2).join("/")}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                      <span className="text-caption-1-semibold text-text-tertiary">
                                        Isolated / Restricted
                                      </span>
                                      <div className="flex flex-wrap gap-1.5">
                                        {manifest.excluded_contexts.map((ex) => (
                                          <span
                                            key={ex}
                                            className="rounded-md border border-separator-border bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium text-text-secondary"
                                          >
                                            {ex}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  </>
                                )}
                              </Popover>
                            </PopoverTrigger>
                          )}

                          {canStartAgent && (
                            <Button
                              variant="primary"
                              size="small"
                              leadingIcon={RiAddLine}
                              aria-label="New session"
                              aria-haspopup="dialog"
                              className="min-h-8 shrink-0"
                              onClick={() => chooseAgent(agentScope)}
                            >
                              New
                            </Button>
                          )}
                          {(ptyConnected || (sessionViewMode === "chat" && chatConnected)) && (
                            <Button
                              variant="secondary"
                              size="small"
                              leadingIcon={RiStopCircleLine}
                              iconOnly
                              aria-label="Stop session"
                              title="Stop session"
                              className="ms-1 min-h-8 min-w-8 shrink-0 text-text-error-primary"
                              onClick={stopPtySession}
                            />
                          )}
                        </div>
                      </div>

                      {inspectedSess && canResumeSession(inspectedSess) &&
                        (selectedSessionId !== "live" || (!chatConnected && !ptyConnected && !chatConnecting)) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-status-yellow-background px-3 py-2 text-caption-1-medium text-status-yellow-text">
                          <span>
                            Closed session (<code>{inspectedSess.id}</code>).
                          </span>
                          <Button
                            variant="secondary"
                            size="small"
                            onClick={() => resumeSession(inspectedSess)}
                          >
                            Resume Session
                          </Button>
                        </div>
                      )}

                      {sessionViewMode === "chat" ? (
                        <div className="flex flex-1 min-h-0 flex-col p-2">
                          <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-sm">
                            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                            <div className="flex items-center justify-between border-b border-separator-border bg-background-secondary-default px-3.5 py-2 text-caption-1-medium text-text-secondary">
                              <div className="flex items-center gap-2 min-w-0 truncate">
                                <AgentIcon
                                  runner={
                                    selectedSessionId === "live"
                                      ? chatCurrentRunner
                                      : sessions.find((x) => x.id === selectedSessionId)?.runner ?? runner
                                  }
                                  size={14}
                                />
                                <span className="truncate">
                                  {selectedSessionId === "live"
                                    ? `${agentLabel(chatCurrentRunner)} · ${inspectedSess ? sessionScopeLabel(inspectedSess) : selectedItem.id}`
                                    : `chat · ${selectedSessionId}`}
                                </span>
                              </div>
                              <div className="ms-2 flex shrink-0 items-center gap-1.5">
                                <span
                                  className={cx(
                                    "shrink-0 rounded-full px-2 py-0.5 text-caption-2-semibold",
                                    chatConnected
                                      ? "bg-notification-success-background text-notification-success-foreground"
                                      : "bg-background-tertiary-default text-text-tertiary"
                                  )}
                                >
                                  {chatStatus}
                                </span>
                                {selectedSessionId === "live" && chatConnectionState === "disconnected" && chatStatus !== "closed" && (
                                  <Button variant="secondary" size="small" onClick={() => chatConnectionRef.current?.retry()}>
                                    Reconnect
                                  </Button>
                                )}
                                <button
                                  type="button"
                                  aria-label={chatRightPanelOpen ? "Collapse file panel" : "Open file panel"}
                                  aria-pressed={chatRightPanelOpen}
                                  title={chatRightPanelOpen ? "Collapse file panel" : "Open file panel"}
                                  disabled={!activeWs}
                                  onClick={() => setChatRightPanelOpen((open) => !open)}
                                  className={cx(
                                    "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:opacity-40",
                                    chatRightPanelOpen
                                      ? "bg-background-primary-default text-text-primary"
                                      : "text-foreground-icon-tertiary hover:bg-background-secondary-hover hover:text-text-primary"
                                  )}
                                >
                                  <RiLayoutRightLine aria-hidden className="size-4" />
                                </button>
                              </div>
                            </div>
                            <AgentChatView
                              key={JSON.stringify([selectedItem.workspace ?? activeWs, selectedItem.id, inspectedSess?.id ?? liveSessionId])}
                              sessionId={selectedSessionId === "live" ? liveSessionId : inspectedSess?.id ?? null}
                              workspace={selectedItem.workspace ?? activeWs}
                              sessionUsageUrl={liveSessionId
                                ? `/api/work-items/${encodeURIComponent(selectedItem.id)}/sessions/${encodeURIComponent(liveSessionId)}/usage?workspace=${encodeURIComponent(selectedItem.workspace ?? activeWs)}`
                                : undefined}
                              branch={selectedSessionId === "live" ? chatBranch : undefined}
                              itemId={selectedItem.id}
                              theme={theme}
                              messages={chatMessages}
                              pendingApprovals={chatPendingApprovals}
                              approvalLevel={chatApprovalLevel}
                              currentModel={chatCurrentModel}
                              availableModels={chatAvailableModels}
                              currentRunner={chatCurrentRunner}
                              thinkingLevel={chatThinkingLevel}
                              activeTurn={chatActiveTurn}
                              liveThinking={chatLiveThinking}
                              liveText={chatLiveText}
                              liveCitations={chatLiveCitations}
                              connected={chatConnected}
                              disconnectedPlaceholder={
                                chatStatus === "reconnecting" ? "Reconnecting to agent…"
                                  : chatStatus === "disconnected" ? "Agent disconnected"
                                  : undefined
                              }
                              queuedPrompts={chatQueuedPrompts}
                              onRemoveQueuedPrompt={(id) => {
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({ type: "remove_queued_prompt", id })
                                  );
                                }
                              }}
                              readOnly={selectedSessionId !== "live" || chatStatus === "closed"}
                              suggestions={chatSuggestions}
                              onOpenLocalFile={activeWs ? openChatFilePreviewTab : undefined}
                              onOpenCitation={activeWs ? openChatCitationTab : undefined}
                              onChangeRunner={(runner) => {
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({ type: "switch_runner", runner })
                                  );
                                }
                              }}
                              onSendMessage={(text, attachments, mode) => {
                                const socket = chatWsRef.current;
                                if (socket?.readyState !== WebSocket.OPEN) return false;
                                socket.send(JSON.stringify({ type: "send_message", text, attachments, mode }));
                                return true;
                              }}
                              onAnswerApproval={(requestId, decision, answers) => {
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({
                                      type: "answer_approval",
                                      request_id: requestId,
                                      decision,
                                      answers,
                                    })
                                  );
                                }
                              }}
                              onChangeApprovalLevel={(level) => {
                                setChatApprovalLevel(level);
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({ type: "set_approval_level", level })
                                  );
                                }
                              }}
                              onChangeModel={(model) => {
                                setChatCurrentModel(model);
                                const activeRunner = inspectedSess?.runner ?? runner;
                                saveRunnerModel(activeRunner, model);
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({ type: "set_model", model })
                                  );
                                }
                              }}
                              onChangeThinkingLevel={(level) => {
                                setChatThinkingLevel(level);
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(
                                    JSON.stringify({ type: "set_thinking_level", level })
                                  );
                                }
                              }}
                              onInterrupt={() => {
                                if (chatWsRef.current?.readyState === WebSocket.OPEN) {
                                  chatWsRef.current.send(JSON.stringify({ type: "interrupt" }));
                                }
                              }}
                            />
                            </div>
                            {chatRightPanelOpen && (
                              <div className="flex min-h-0 w-[45%] min-w-[260px] max-w-[560px] shrink-0 overflow-hidden">
                                <WorkspaceRightPanel
                                  tabs={chatRightTabs}
                                  activeTabId={chatActiveRightTabId}
                                  theme={theme}
                                  onSelectTab={setChatActiveRightTabId}
                                  onCloseTab={closeChatRightTab}
                                  onCollapse={() => setChatRightPanelOpen(false)}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                      <div className="flex flex-1 min-h-0 flex-col p-2">
                        <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border border-(--color-terminal-border) bg-(--color-terminal-bg) shadow-sm">
                          <div className="flex items-center justify-between border-b border-(--color-terminal-border) bg-(--color-terminal-bar) px-3.5 py-2 font-mono text-caption-1-medium text-(--color-terminal-text)">
                            <div className="flex items-center gap-2 min-w-0 truncate">
                              <AgentIcon
                                runner={
                                  selectedSessionId === "live"
                                    ? runner
                                    : sessions.find((x) => x.id === selectedSessionId)?.runner ?? runner
                                }
                                size={14}
                              />
                              <span className="truncate">
                                {selectedSessionId === "live"
                                  ? `${agentLabel(inspectedSess?.runner ?? runner)} · ${inspectedSess ? sessionScopeLabel(inspectedSess) : selectedItem.id}`
                                  : `transcript · ${selectedSessionId}`}
                              </span>
                            </div>
                            <span
                              className={cx(
                                "ms-2 shrink-0 rounded-full px-2 py-0.5 text-caption-2-semibold",
                                ptyConnected
                                  ? "bg-notification-success-background text-notification-success-foreground"
                                  : "bg-background-tertiary-default text-text-tertiary"
                              )}
                            >
                              {ptyConnected ? "connected" : "idle"}
                            </span>
                          </div>
                          <div className="flex-1 min-h-0 px-2.5 py-2 bg-(--color-terminal-bg)">
                            {selectedSessionId === "live" ? (
                              <div ref={termElRef} className="xterm-host" />
                            ) : (
                              <div ref={replayElRef} className="xterm-host" />
                            )}
                          </div>
                        </div>
                      </div>
                      )}
                    </>
                  );
                })()}
                </div>
              </section>}
            </div>
          </div>
        )}
      </Modal>

      <AgentPickerModal
        isOpen={drawerOpen && pendingAgentScope !== null}
        onClose={() => setPendingAgentScope(null)}
        preferredMode={preferredMode}
        setPreferredMode={setPreferredMode}
        visibleRunners={visibleRunners}
        agentSettings={agentSettings}
        supportsChatMode={supportsChatMode}
        getSavedRunnerModel={getSavedRunnerModel}
        agentLabel={agentLabel}
        onSelectRunner={(option) => {
          if (!pendingAgentScope) return;
          setPendingAgentScope(null);
          setRunner(option);
          startPtySession(pendingAgentScope, option);
        }}
      />

      <AddWorkspaceModal
        isOpen={addWorkspaceOpen}
        onOpenChange={setAddWorkspaceOpen}
        onCreated={async (workspaceId) => {
          await fetchWorkspaces();
          setSelectedWorkspaces((prev) => (prev.includes(workspaceId) ? prev : [...prev, workspaceId]));
        }}
      />

      <NewWorkItemModal
        isOpen={newModalOpen}
        onOpenChange={changeNewModal}
        onSubmit={createNewItem}
        creating={creating}
        newKind={newKind}
        setNewKind={setNewKind}
        newId={newId}
        setNewId={setNewId}
        newIdRef={newIdRef}
        newTitle={newTitle}
        setNewTitle={setNewTitle}
        newTitleRef={newTitleRef}
        newDescription={newDescription}
        setNewDescription={setNewDescription}
        newDraft={newDraft}
        setNewDraft={setNewDraft}
        newTags={newTags}
        setNewTags={setNewTags}
        existingTags={existingTags}
        workspaces={workspaces}
        newWorkspace={newWorkspace}
        setNewWorkspace={setNewWorkspace}
        pendingFiles={pendingNewFiles}
        setPendingFiles={setPendingNewFiles}
        createAttempted={createAttempted}
        createError={createError}
        theme={theme}
      />

      <GcloudAuthModal
        isOpen={gcloudModalOpen}
        status={gcloudStatus}
        checking={checkingGcloud}
        disabling={disablingGcloud}
        onRecheck={() => checkGcloudStatus(false)}
        onStatusUpdated={(next) => setGcloudStatus(next)}
        onProceed={() => setGcloudModalOpen(false)}
        onDisableGcloud={disableGcloud}
      />

      {pendingSection && (
        <AlertDialog
          isOpen
          variant="danger"
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={() => {
            const next = pendingSection;
            setPendingSection(null);
            setIcmDirty(false);
            setActiveSection(next);
            if (next === "board") setActiveView("board");
          }}
          onOpenChange={(open) => { if (!open) setPendingSection(null); }}
        />
      )}
    </div>
  );
}

function parseArtifactLine(line: string): {
  kind: "done" | "warn" | "todo";
  icon: string;
  file: string;
  status: string;
} {
  const m = line.match(/^-\s+\[(x|!| )\]\s+`([^`]+)`\s*[—-]\s*(.+)$/i);
  if (!m) {
    return { kind: "todo", icon: "○", file: line.replace(/^- /, ""), status: "" };
  }
  const mark = m[1].toLowerCase();
  return {
    kind: mark === "x" ? "done" : mark === "!" ? "warn" : "todo",
    icon: mark === "x" ? "✓" : mark === "!" ? "!" : "○",
    file: m[2],
    status: m[3].trim(),
  };
}

function parseRevisionLine(line: string): { time: string; tag: string; message: string } {
  const m = line.match(/^-\s+`([^`]+)`\s+`([^`]+)`:\s*(.+)$/);
  if (!m) {
    return { time: "", tag: "", message: line.replace(/^- /, "") };
  }
  return { time: m[1], tag: m[2], message: m[3] };
}
