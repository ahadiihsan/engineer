import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  RiAddLine,
  RiArrowGoBackLine,
  RiCheckboxCircleLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiErrorWarningLine,
  RiFileList3Line,
  RiGitBranchLine,
  RiGlobalLine,
  RiInformationLine,
  RiLockLine,
  RiRefreshLine,
  RiSaveLine,
  RiShieldCheckLine,
  RiShieldLine,
  RiStarFill,
  RiStarLine,
  RiTeamLine,
  RiUploadCloudLine,
  RiUserLine,
} from "@remixicon/react";
import {
  createPolicy,
  getActors,
  getPolicyDraft,
  isIcmApiError,
  listPolicies,
  publishPolicy,
  saveActors,
  savePolicyDraft,
} from "../api";
import type {
  ActorDirectory,
  ActorProfile,
  ContextPolicyDef,
  ContextSource,
  PolicyScope,
  PolicySummary,
  ResourceResolutionMode,
  TargetAccessMode,
  TargetAccessRule,
} from "../types";
import { Button, IconButton } from "@/ds/Button";
import { EmptyState } from "@/ds/EmptyState";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Segmented } from "@/ds/Segmented";
import { Select } from "@/ds/Select";
import { Spinner } from "@/ds/Spinner";
import { Tabs } from "@/ds/Tabs";
import { Tag, type TagTone } from "@/ds/Tag";
import { SearchField, TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

type ViewTab = "policies" | "actors";
type ScopeFilter = "all" | PolicyScope;
const NO_DEFAULT_ACTOR = "__none__";
type SourceKind = ContextSource["kind"];

interface Feedback {
  tone: "success" | "error";
  message: string;
}

interface PolicyKey {
  scope: PolicyScope;
  id: string;
}

interface KeyedItem<T> {
  key: string;
  value: T;
}

const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  workspace_file: "WorkspaceFile",
  work_item_file: "WorkItemFile",
  node_artifact: "NodeArtifact",
  repo_file: "RepoFile",
  inline_note: "InlineNote",
};

const EDITABLE_SOURCE_KINDS: SourceKind[] = [
  "workspace_file",
  "work_item_file",
  "node_artifact",
  "repo_file",
];

let nextClientKey = 1;
function makeClientKey(prefix: string): string {
  const key = `${prefix}-${nextClientKey}`;
  nextClientKey += 1;
  return key;
}

function errorMessage(err: unknown, fallback: string): string {
  if (isIcmApiError(err)) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

function policyCompositeKey(scope: PolicyScope, id: string): string {
  return `${scope}:${id}`;
}

function defaultActorStorageKey(workspaceId: string): string {
  return `engineer.icm.defaultActor.${workspaceId}`;
}

function readStoredDefaultActor(workspaceId: string): string | null {
  try {
    const val = window.localStorage.getItem(defaultActorStorageKey(workspaceId));
    return val && val.trim() ? val : null;
  } catch {
    return null;
  }
}

function writeStoredDefaultActor(workspaceId: string, actorId: string | null): void {
  try {
    const key = defaultActorStorageKey(workspaceId);
    if (actorId && actorId.trim()) {
      window.localStorage.setItem(key, actorId.trim());
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

function normalizeSource(source: ContextSource): ContextSource {
  const mode: ResourceResolutionMode = source.resolution_mode ?? "live_with_hash_check";
  switch (source.kind) {
    case "workspace_file":
      return { kind: "workspace_file", path: source.path, resolution_mode: mode };
    case "work_item_file":
      return { kind: "work_item_file", path: source.path, resolution_mode: mode };
    case "node_artifact":
      return {
        kind: "node_artifact",
        node_id: source.node_id,
        path: source.path,
        resolution_mode: mode,
      };
    case "repo_file":
      return {
        kind: "repo_file",
        repo: source.repo,
        path: source.path,
        resolution_mode: mode,
      };
    case "inline_note":
      return {
        kind: "inline_note",
        name: source.name,
        content: source.content,
        resolution_mode: mode,
      };
  }
}

function normalizePolicy(policy: ContextPolicyDef): ContextPolicyDef {
  return {
    id: policy.id,
    scope: policy.scope,
    name: policy.name,
    description: policy.description ?? "",
    version: policy.version ?? 0,
    mount: (policy.mount ?? []).map(normalizeSource),
    reference: (policy.reference ?? []).map(normalizeSource),
    exclude: [...(policy.exclude ?? [])],
    hard_exclude: [...(policy.hard_exclude ?? [])],
    targets: (policy.targets ?? []).map((t) => ({
      repo: t.repo,
      mode: t.mode ?? "read_only",
      allowed_paths: [...(t.allowed_paths ?? [])],
      excluded_paths: [...(t.excluded_paths ?? [])],
    })),
    instruction_constraints: [...(policy.instruction_constraints ?? [])],
    updated_at: policy.updated_at ?? null,
  };
}

function policyComparableJson(policy: ContextPolicyDef): string {
  const normalized = normalizePolicy(policy);
  return JSON.stringify({
    id: normalized.id,
    scope: normalized.scope,
    name: normalized.name,
    description: normalized.description,
    mount: normalized.mount,
    reference: normalized.reference,
    exclude: normalized.exclude,
    hard_exclude: normalized.hard_exclude,
    targets: normalized.targets,
    instruction_constraints: normalized.instruction_constraints,
  });
}

function actorListComparableJson(actors: ActorProfile[]): string {
  return JSON.stringify(
    actors.map((a) => ({
      id: a.id,
      name: a.name,
      roles: a.roles,
      description: a.description,
    })),
  );
}

function convertSourceKind(prev: ContextSource, nextKind: SourceKind): ContextSource {
  const mode: ResourceResolutionMode = prev.resolution_mode ?? "live_with_hash_check";
  const prevPath = "path" in prev ? prev.path : "";
  const prevNodeId = prev.kind === "node_artifact" ? prev.node_id : "";
  const prevRepo = prev.kind === "repo_file" ? prev.repo : "";

  switch (nextKind) {
    case "workspace_file":
      return { kind: "workspace_file", path: prevPath, resolution_mode: mode };
    case "work_item_file":
      return { kind: "work_item_file", path: prevPath, resolution_mode: mode };
    case "node_artifact":
      return {
        kind: "node_artifact",
        node_id: prevNodeId,
        path: prevPath,
        resolution_mode: mode,
      };
    case "repo_file":
      return {
        kind: "repo_file",
        repo: prevRepo,
        path: prevPath,
        resolution_mode: mode,
      };
    case "inline_note":
      return {
        kind: "inline_note",
        name: prev.kind === "inline_note" ? prev.name : "",
        content: prev.kind === "inline_note" ? prev.content : "",
        resolution_mode: mode,
      };
  }
}

function formatTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function FeedbackBanner({
  feedback,
  onDismiss,
}: {
  feedback: Feedback;
  onDismiss: () => void;
}) {
  const isError = feedback.tone === "error";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={cx(
        "flex items-center justify-between gap-3 rounded-card border px-3.5 py-2.5 text-compact font-normal",
        isError
          ? "border-fail bg-fail/8 text-fail"
          : "border-line bg-ink/6 text-ink",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {isError ? (
          <RiErrorWarningLine className="size-4 shrink-0" aria-hidden />
        ) : (
          <RiCheckboxCircleLine className="size-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 break-words">{feedback.message}</span>
      </div>
      <IconButton
        variant="quiet"
        size="tiny"
        icon={RiCloseLine}
        label="Dismiss message"
        onPress={onDismiss}
      />
    </div>
  );
}

function StringListEditor({
  items,
  onChange,
  placeholder,
  addLabel = "Add",
  emptyText,
  mono = true,
  tone = "soft",
  ariaLabel,
  disabled = false,
}: {
  items: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  addLabel?: string;
  emptyText: string;
  mono?: boolean;
  tone?: TagTone;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");

  const addCurrent = () => {
    const cleaned = draft.trim();
    if (!cleaned) return;
    if (items.includes(cleaned)) {
      setDraft("");
      return;
    }
    onChange([...items, cleaned]);
    setDraft("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addCurrent();
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-end gap-2" onKeyDown={handleKeyDown}>
        <TextField
          aria-label={ariaLabel}
          placeholder={placeholder}
          size="small"
          className="min-w-0 flex-1"
          inputClassName={mono ? "font-mono text-caption font-normal [direction:ltr]" : undefined}
          value={draft}
          isDisabled={disabled}
          onChange={setDraft}
        />
        <Button
          variant="secondary"
          size="small"
          icon={RiAddLine}
          isDisabled={disabled || !draft.trim()}
          onPress={addCurrent}
        >
          {addLabel}
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="rounded-card border border-dashed border-line bg-ground px-3 py-2 text-caption font-normal text-ink-soft">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${ariaLabel} items`}>
          {items.map((item) => (
            <li key={item}>
              <Tag
                tone={tone}
                className="gap-1.5 rounded-control px-2 py-1"
              >
                <span
                  dir={mono ? "ltr" : undefined}
                  className={cx(
                    "break-all",
                    mono ? "font-mono text-caption" : "text-caption",
                  )}
                >
                  {item}
                </span>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remove ${item}`}
                    onClick={() => onChange(items.filter((entry) => entry !== item))}
                    className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm opacity-75 outline-none transition-opacity duration-150 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ink"
                  >
                    <RiCloseLine className="size-3.5" aria-hidden />
                  </button>
                )}
              </Tag>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SourceListEditor({
  title,
  description,
  entries,
  onChangeEntries,
  addLabel,
  emptyText,
  disabled,
}: {
  title: string;
  description: string;
  entries: KeyedItem<ContextSource>[];
  onChangeEntries: (next: KeyedItem<ContextSource>[]) => void;
  addLabel: string;
  emptyText: string;
  disabled: boolean;
}) {
  const handleAdd = () => {
    onChangeEntries([
      ...entries,
      {
        key: makeClientKey("src"),
        value: {
          kind: "workspace_file",
          path: "",
          resolution_mode: "live_with_hash_check",
        },
      },
    ]);
  };

  const updateAt = (key: string, updater: (prev: ContextSource) => ContextSource) => {
    onChangeEntries(
      entries.map((entry) =>
        entry.key === key ? { ...entry, value: updater(entry.value) } : entry,
      ),
    );
  };

  const removeKey = (key: string) => {
    onChangeEntries(entries.filter((entry) => entry.key !== key));
  };

  return (
    <section className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-heading text-ink">{title}</h3>
            <Tag tone="outline">
              {entries.length}
            </Tag>
          </div>
          <p className="text-compact font-normal text-ink-soft">{description}</p>
        </div>
        <Button
          variant="secondary"
          size="small"
          icon={RiAddLine}
          isDisabled={disabled}
          onPress={handleAdd}
        >
          {addLabel}
        </Button>
      </div>

      {entries.length === 0 ? (
        <p className="rounded-card border border-dashed border-line bg-ground px-3.5 py-3 text-compact font-normal text-ink-soft">
          {emptyText}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {entries.map(({ key, value: source }, idx) => {
            const kindOptions: SourceKind[] =
              source.kind === "inline_note"
                ? [...EDITABLE_SOURCE_KINDS, "inline_note"]
                : EDITABLE_SOURCE_KINDS;
            const mode: ResourceResolutionMode =
              source.resolution_mode ?? "live_with_hash_check";

            return (
              <div
                key={key}
                className="flex flex-col gap-3 rounded-panel border border-line bg-ground p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Select<SourceKind>
                      label={`${title} source ${idx + 1} kind`}
                      isLabelHidden
                      size="small"
                      value={source.kind}
                      isDisabled={disabled}
                      options={kindOptions.map((kind) => ({ id: kind, label: SOURCE_KIND_LABELS[kind] }))}
                      onChange={(nextKind) => updateAt(key, (prev) => convertSourceKind(prev, nextKind))}
                      className="min-w-40"
                    />

                    <Segmented<ResourceResolutionMode>
                      label={`${title} source ${idx + 1} resolution mode`}
                      size="small"
                      value={mode}
                      isDisabled={disabled}
                      options={[
                        { id: "live_with_hash_check", label: "LiveWithHashCheck" },
                        { id: "captured_copy", label: "CapturedCopy" },
                      ]}
                      onChange={(resolution_mode) => updateAt(key, (prev) => ({ ...prev, resolution_mode }))}
                    />
                  </div>

                  <IconButton
                    variant="quiet"
                    size="tiny"
                    icon={RiDeleteBinLine}
                    label={`Remove ${title} source ${idx + 1}`}
                    isDisabled={disabled}
                    onPress={() => removeKey(key)}
                  />
                </div>

                {source.kind === "workspace_file" && (
                  <TextField
                    label="Workspace Path"
                    placeholder="docs/architecture.md"
                    size="small"
                    inputClassName="font-mono text-caption font-normal [direction:ltr]"
                    isDisabled={disabled}
                    value={source.path}
                    onChange={(path) =>
                      updateAt(key, (prev) =>
                        prev.kind === "workspace_file" ? { ...prev, path } : prev,
                      )
                    }
                  />
                )}

                {source.kind === "work_item_file" && (
                  <TextField
                    label="Work Item Path"
                    placeholder="brief.md"
                    size="small"
                    inputClassName="font-mono text-caption font-normal [direction:ltr]"
                    isDisabled={disabled}
                    value={source.path}
                    onChange={(path) =>
                      updateAt(key, (prev) =>
                        prev.kind === "work_item_file" ? { ...prev, path } : prev,
                      )
                    }
                  />
                )}

                {source.kind === "node_artifact" && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <TextField
                      label="Producer Node ID"
                      placeholder="design"
                      size="small"
                      inputClassName="font-mono text-caption font-normal [direction:ltr]"
                      isDisabled={disabled}
                      value={source.node_id}
                      onChange={(node_id) =>
                        updateAt(key, (prev) =>
                          prev.kind === "node_artifact" ? { ...prev, node_id } : prev,
                        )
                      }
                    />
                    <TextField
                      label="Artifact Path"
                      placeholder="spec.md"
                      size="small"
                      inputClassName="font-mono text-caption font-normal [direction:ltr]"
                      isDisabled={disabled}
                      value={source.path}
                      onChange={(path) =>
                        updateAt(key, (prev) =>
                          prev.kind === "node_artifact" ? { ...prev, path } : prev,
                        )
                      }
                    />
                  </div>
                )}

                {source.kind === "repo_file" && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <TextField
                      label="Repository"
                      placeholder="backend"
                      size="small"
                      inputClassName="font-mono text-caption font-normal [direction:ltr]"
                      isDisabled={disabled}
                      value={source.repo}
                      onChange={(repo) =>
                        updateAt(key, (prev) =>
                          prev.kind === "repo_file" ? { ...prev, repo } : prev,
                        )
                      }
                    />
                    <TextField
                      label="File Path"
                      placeholder="README.md"
                      size="small"
                      inputClassName="font-mono text-caption font-normal [direction:ltr]"
                      isDisabled={disabled}
                      value={source.path}
                      onChange={(path) =>
                        updateAt(key, (prev) =>
                          prev.kind === "repo_file" ? { ...prev, path } : prev,
                        )
                      }
                    />
                  </div>
                )}

                {source.kind === "inline_note" && (
                  <div className="flex flex-col gap-3">
                    <TextField
                      label="Inline Note Name"
                      placeholder="guidelines"
                      size="small"
                      inputClassName="font-mono text-caption font-normal [direction:ltr]"
                      isDisabled={disabled}
                      value={source.name}
                      onChange={(name) =>
                        updateAt(key, (prev) =>
                          prev.kind === "inline_note" ? { ...prev, name } : prev,
                        )
                      }
                    />
                    <TextField
                      label="Content"
                      rows={3}
                      growsWithText
                      size="small"
                      isDisabled={disabled}
                      value={source.content}
                      onChange={(content) =>
                        updateAt(key, (prev) =>
                          prev.kind === "inline_note" ? { ...prev, content } : prev,
                        )
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

interface PolicyEditorBuffers {
  mount: KeyedItem<ContextSource>[];
  reference: KeyedItem<ContextSource>[];
  targets: KeyedItem<TargetAccessRule>[];
}

function buildBuffers(policy: ContextPolicyDef): PolicyEditorBuffers {
  return {
    mount: policy.mount.map((value) => ({ key: makeClientKey("mnt"), value })),
    reference: policy.reference.map((value) => ({ key: makeClientKey("ref"), value })),
    targets: policy.targets.map((value) => ({ key: makeClientKey("tgt"), value })),
  };
}

function buildPolicyFromDraft(
  base: ContextPolicyDef,
  buffers: PolicyEditorBuffers,
): ContextPolicyDef {
  return {
    ...base,
    mount: buffers.mount.map((entry) => entry.value),
    reference: buffers.reference.map((entry) => entry.value),
    targets: buffers.targets.map((entry) => entry.value),
  };
}

function validateActorProfiles(actors: ActorProfile[]): string | null {
  const seen = new Set<string>();
  for (const actor of actors) {
    const id = actor.id.trim();
    if (!SLUG_RE.test(id)) {
      return `Actor ID '${id || "(empty)"}' must start with an ASCII letter or digit and use only letters, digits, '-', or '_' (max 128 chars).`;
    }
    if (!actor.name.trim()) {
      return `Actor '${id}' must have a non-empty display name.`;
    }
    if (seen.has(id)) {
      return `Duplicate actor ID '${id}'.`;
    }
    seen.add(id);
  }
  return null;
}

export function PolicyLibraryView({ workspaceId }: { workspaceId: string }) {
  const hasWorkspace = Boolean(workspaceId);
  const apiWorkspace = workspaceId || "__global__";
  const [activeTab, setActiveTab] = useState<ViewTab>("policies");

  // Policy library state
  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [loadingPolicies, setLoadingPolicies] = useState(true);
  const [policiesError, setPoliciesError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<PolicyKey | null>(null);

  // Create policy form state
  const [isCreating, setIsCreating] = useState(false);
  const [newScope, setNewScope] = useState<PolicyScope>(hasWorkspace ? "workspace" : "global");
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Selected policy draft editor state
  const [draft, setDraft] = useState<ContextPolicyDef | null>(null);
  const [buffers, setBuffers] = useState<PolicyEditorBuffers>({
    mount: [],
    reference: [],
    targets: [],
  });
  const [draftBaseline, setDraftBaseline] = useState<ContextPolicyDef | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [policyFeedback, setPolicyFeedback] = useState<Feedback | null>(null);

  // Local actors directory state
  const [actors, setActors] = useState<KeyedItem<ActorProfile>[]>([]);
  const [actorsBaseline, setActorsBaseline] = useState<ActorProfile[]>([]);
  const [defaultActorId, setDefaultActorId] = useState<string | null>(() =>
    readStoredDefaultActor(workspaceId),
  );
  const [loadingActors, setLoadingActors] = useState(true);
  const [actorsError, setActorsError] = useState<string | null>(null);
  const [savingActors, setSavingActors] = useState(false);
  const [actorsFeedback, setActorsFeedback] = useState<Feedback | null>(null);

  const loadDraftSeqRef = useRef(0);
  const listFade = useScrollFade();
  const editorFade = useScrollFade();
  const actorsFade = useScrollFade();

  const effectiveDraft = useMemo(() => {
    if (!draft) return null;
    return buildPolicyFromDraft(draft, buffers);
  }, [draft, buffers]);

  const isPolicyDirty = useMemo(() => {
    if (!effectiveDraft || !draftBaseline) return false;
    return policyComparableJson(effectiveDraft) !== policyComparableJson(draftBaseline);
  }, [effectiveDraft, draftBaseline]);

  const plainActors = useMemo(() => actors.map((a) => a.value), [actors]);

  const isActorsDirty = useMemo(() => {
    return actorListComparableJson(plainActors) !== actorListComparableJson(actorsBaseline);
  }, [plainActors, actorsBaseline]);

  const selectedSummary = useMemo(() => {
    if (!selectedKey) return null;
    return (
      policies.find(
        (p) => p.scope === selectedKey.scope && p.id === selectedKey.id,
      ) ?? null
    );
  }, [policies, selectedKey]);

  const filteredPolicies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return policies.filter((p) => {
      if (scopeFilter !== "all" && p.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });
  }, [policies, scopeFilter, searchQuery]);

  const loadPolicyDraftFor = useCallback(
    async (target: PolicyKey) => {
      const seq = loadDraftSeqRef.current + 1;
      loadDraftSeqRef.current = seq;
      setLoadingDraft(true);
      setDraftError(null);
      setPolicyFeedback(null);
      try {
        const loaded = normalizePolicy(
          await getPolicyDraft(apiWorkspace, target.scope, target.id),
        );
        if (loadDraftSeqRef.current !== seq) return;
        setDraft(loaded);
        setBuffers(buildBuffers(loaded));
        setDraftBaseline(loaded);
      } catch (err) {
        if (loadDraftSeqRef.current !== seq) return;
        setDraft(null);
        setBuffers({ mount: [], reference: [], targets: [] });
        setDraftBaseline(null);
        setDraftError(errorMessage(err, "Failed to load policy draft."));
      } finally {
        if (loadDraftSeqRef.current === seq) {
          setLoadingDraft(false);
        }
      }
    },
    [apiWorkspace],
  );

  const refreshPolicies = useCallback(
    async (preferredSelection?: PolicyKey | null) => {
      setLoadingPolicies(true);
      setPoliciesError(null);
      try {
        const list = await listPolicies(apiWorkspace);
        setPolicies(list);
        const target =
          preferredSelection !== undefined ? preferredSelection : selectedKey;
        if (
          target &&
          list.some((p) => p.scope === target.scope && p.id === target.id)
        ) {
          setSelectedKey(target);
        } else if (list.length > 0 && preferredSelection === undefined && !selectedKey) {
          const first: PolicyKey = { scope: list[0].scope, id: list[0].id };
          setSelectedKey(first);
          void loadPolicyDraftFor(first);
        }
      } catch (err) {
        setPoliciesError(errorMessage(err, "Failed to load context policies."));
      } finally {
        setLoadingPolicies(false);
      }
    },
    [apiWorkspace, selectedKey, loadPolicyDraftFor],
  );

  const refreshActors = useCallback(async () => {
    if (!hasWorkspace) {
      setActors([]);
      setActorsBaseline([]);
      setActorsError(null);
      setLoadingActors(false);
      return;
    }
    setLoadingActors(true);
    setActorsError(null);
    try {
      const directory = await getActors(workspaceId);
      const loaded = (directory.actors ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        roles: [...(a.roles ?? [])],
        description: a.description ?? "",
      }));
      setActors(loaded.map((value) => ({ key: makeClientKey("act"), value })));
      setActorsBaseline(loaded);
    } catch (err) {
      setActorsError(errorMessage(err, "Failed to load actors.yaml."));
    } finally {
      setLoadingActors(false);
    }
  }, [workspaceId]);

  // Initial load and reload when workspaceId changes
  useEffect(() => {
    loadDraftSeqRef.current += 1;
    setSelectedKey(null);
    setDraft(null);
    setBuffers({ mount: [], reference: [], targets: [] });
    setDraftBaseline(null);
    setDraftError(null);
    setPolicyFeedback(null);
    setActorsFeedback(null);
    setDefaultActorId(hasWorkspace ? readStoredDefaultActor(workspaceId) : null);
    setNewScope(hasWorkspace ? "workspace" : "global");
    setIsCreating(false);
    setCreateError(null);

    let cancelled = false;
    setLoadingPolicies(true);
    setPoliciesError(null);
    listPolicies(apiWorkspace)
      .then((list) => {
        if (cancelled) return;
        setPolicies(list);
        if (list.length > 0) {
          const first: PolicyKey = { scope: list[0].scope, id: list[0].id };
          setSelectedKey(first);
          void loadPolicyDraftFor(first);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPoliciesError(errorMessage(err, "Failed to load context policies."));
      })
      .finally(() => {
        if (!cancelled) setLoadingPolicies(false);
      });

    void refreshActors();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const handleSelectPolicy = (summary: PolicySummary) => {
    const nextKey: PolicyKey = { scope: summary.scope, id: summary.id };
    if (
      selectedKey &&
      selectedKey.scope === nextKey.scope &&
      selectedKey.id === nextKey.id
    ) {
      return;
    }
    setSelectedKey(nextKey);
    editorFade.reset();
    void loadPolicyDraftFor(nextKey);
  };

  const handleCreatePolicy = async () => {
    const id = newId.trim();
    const name = newName.trim();
    if (!SLUG_RE.test(id)) {
      setCreateError(
        "Policy ID must start with an ASCII letter or digit and use only letters, digits, '-', or '_'.",
      );
      return;
    }
    if (!name) {
      setCreateError("Policy name is required.");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const payload: ContextPolicyDef = {
        id,
        scope: newScope,
        name,
        description: newDescription.trim(),
        version: 0,
        mount: [],
        reference: [],
        exclude: [],
        hard_exclude: [],
        targets: [],
        instruction_constraints: [],
      };
      const created = normalizePolicy(
        await createPolicy({ workspace: apiWorkspace, policy: payload }),
      );
      const nextKey: PolicyKey = { scope: created.scope, id: created.id };
      setIsCreating(false);
      setNewId("");
      setNewName("");
      setNewDescription("");
      if (scopeFilter !== "all" && scopeFilter !== created.scope) {
        setScopeFilter("all");
      }
      setSearchQuery("");
      setSelectedKey(nextKey);
      setDraft(created);
      setBuffers(buildBuffers(created));
      setDraftBaseline(created);
      setDraftError(null);
      setPolicyFeedback({
        tone: "success",
        message: `Created draft policy ${created.scope}:${created.id}.`,
      });
      await refreshPolicies(nextKey);
    } catch (err) {
      setCreateError(errorMessage(err, "Failed to create policy."));
    } finally {
      setCreating(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!effectiveDraft) return;
    if (!effectiveDraft.name.trim()) {
      setPolicyFeedback({ tone: "error", message: "Policy name is required." });
      return;
    }
    setSavingDraft(true);
    setPolicyFeedback(null);
    try {
      const saved = normalizePolicy(
        await savePolicyDraft(
          apiWorkspace,
          effectiveDraft.scope,
          effectiveDraft.id,
          effectiveDraft,
        ),
      );
      setDraft(saved);
      setBuffers(buildBuffers(saved));
      setDraftBaseline(saved);
      setPolicyFeedback({
        tone: "success",
        message: `Saved draft for ${saved.scope}:${saved.id}.`,
      });
      await refreshPolicies({ scope: saved.scope, id: saved.id });
    } catch (err) {
      setPolicyFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to save policy draft."),
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handlePublish = async () => {
    if (!effectiveDraft) return;
    if (!effectiveDraft.name.trim()) {
      setPolicyFeedback({ tone: "error", message: "Policy name is required." });
      return;
    }
    setPublishing(true);
    setPolicyFeedback(null);
    try {
      let savedBeforePublish = false;
      let current = effectiveDraft;
      if (isPolicyDirty) {
        const saved = normalizePolicy(
          await savePolicyDraft(
            apiWorkspace,
            effectiveDraft.scope,
            effectiveDraft.id,
            effectiveDraft,
          ),
        );
        current = saved;
        setDraft(saved);
        setBuffers(buildBuffers(saved));
        setDraftBaseline(saved);
        savedBeforePublish = true;
      }
      const published = await publishPolicy(
        apiWorkspace,
        current.scope,
        current.id,
      );
      setPolicyFeedback({
        tone: "success",
        message: savedBeforePublish
          ? `Saved draft and published immutable version v${published.version}.`
          : `Published immutable version v${published.version}.`,
      });
      await refreshPolicies({ scope: current.scope, id: current.id });
    } catch (err) {
      setPolicyFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to publish policy version."),
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleRevertDraft = () => {
    if (!draftBaseline) return;
    setDraft(draftBaseline);
    setBuffers(buildBuffers(draftBaseline));
    setPolicyFeedback(null);
  };

  const handleAddTargetRule = () => {
    setBuffers((prev) => ({
      ...prev,
      targets: [
        ...prev.targets,
        {
          key: makeClientKey("tgt"),
          value: {
            repo: "",
            mode: "read_only",
            allowed_paths: [],
            excluded_paths: [],
          },
        },
      ],
    }));
  };

  const updateTargetRule = (
    key: string,
    updater: (prev: TargetAccessRule) => TargetAccessRule,
  ) => {
    setBuffers((prev) => ({
      ...prev,
      targets: prev.targets.map((entry) =>
        entry.key === key ? { ...entry, value: updater(entry.value) } : entry,
      ),
    }));
  };

  const removeTargetRule = (key: string) => {
    setBuffers((prev) => ({
      ...prev,
      targets: prev.targets.filter((entry) => entry.key !== key),
    }));
  };

  // Actors handlers
  const handleAddActor = () => {
    setActors((prev) => [
      ...prev,
      {
        key: makeClientKey("act"),
        value: {
          id: "",
          name: "",
          roles: [],
          description: "",
        },
      },
    ]);
    setActorsFeedback(null);
  };

  const updateActor = (key: string, patch: Partial<ActorProfile>) => {
    setActors((prev) =>
      prev.map((entry) =>
        entry.key === key
          ? { ...entry, value: { ...entry.value, ...patch } }
          : entry,
      ),
    );
  };

  const removeActor = (key: string) => {
    const removed = actors.find((a) => a.key === key)?.value;
    setActors((prev) => prev.filter((entry) => entry.key !== key));
    if (removed && defaultActorId === removed.id) {
      setDefaultActorId(null);
      writeStoredDefaultActor(workspaceId, null);
    }
  };

  const handleSelectDefaultActor = (actorId: string | null) => {
    const normalized = actorId && actorId.trim() ? actorId.trim() : null;
    setDefaultActorId(normalized);
    writeStoredDefaultActor(workspaceId, normalized);
  };

  const handleSaveActors = async () => {
    const payloadActors: ActorProfile[] = plainActors.map((a) => ({
      id: a.id.trim(),
      name: a.name.trim(),
      roles: a.roles.map((r) => r.trim()).filter(Boolean),
      description: a.description.trim(),
    }));
    const validationError = validateActorProfiles(payloadActors);
    if (validationError) {
      setActorsFeedback({ tone: "error", message: validationError });
      return;
    }

    setSavingActors(true);
    setActorsFeedback(null);
    try {
      const directory: ActorDirectory = {
        enforcement: "advisory_local",
        actors: payloadActors,
      };
      const saved = await saveActors(workspaceId, directory);
      const savedActors = (saved.actors ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        roles: [...(a.roles ?? [])],
        description: a.description ?? "",
      }));
      setActors(savedActors.map((value) => ({ key: makeClientKey("act"), value })));
      setActorsBaseline(savedActors);

      // Keep local default actor valid if renamed/removed
      if (
        defaultActorId &&
        !savedActors.some((a) => a.id === defaultActorId)
      ) {
        handleSelectDefaultActor(null);
      }

      setActorsFeedback({
        tone: "success",
        message: `Saved ${savedActors.length} local actor${savedActors.length === 1 ? "" : "s"} to actors.yaml.`,
      });
    } catch (err) {
      setActorsFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to save actors.yaml."),
      });
    } finally {
      setSavingActors(false);
    }
  };

  const handleRevertActors = () => {
    setActors(actorsBaseline.map((value) => ({ key: makeClientKey("act"), value })));
    setActorsFeedback(null);
  };

  const handleRefreshAll = () => {
    void refreshPolicies();
    if (selectedKey) {
      void loadPolicyDraftFor(selectedKey);
    }
    void refreshActors();
  };

  const busyPolicy = savingDraft || publishing;

  const policiesPanel = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ground md:flex-row">
      {/* Left Sidebar */}
      <aside className="flex max-h-80 w-full shrink-0 flex-col border-b border-line bg-surface md:max-h-none md:w-80 md:border-e md:border-b-0">
        <div className="flex shrink-0 flex-col gap-3 border-b border-line p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-heading text-ink">Policies</h2>
            <Button
              variant={isCreating ? "secondary" : "primary"}
              size="small"
              icon={isCreating ? RiCloseLine : RiAddLine}
              onPress={() => {
                setIsCreating((prev) => !prev);
                setCreateError(null);
              }}
            >
              {isCreating ? "Cancel" : "New Policy"}
            </Button>
          </div>

          {isCreating && (
            <div
              className="flex flex-col gap-2.5 rounded-panel border border-line-strong bg-ground p-3"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setIsCreating(false);
                  setCreateError(null);
                }
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-caption font-semibold text-ink">
                  Create Policy Draft
                </span>
              </div>

              <Select<PolicyScope>
                label="Scope"
                size="small"
                value={newScope}
                isDisabled={creating}
                options={[
                  { id: "workspace", label: "Workspace", isDisabled: !hasWorkspace },
                  { id: "global", label: "Global" },
                ]}
                onChange={setNewScope}
              />

              <TextField
                label="Policy ID"
                placeholder="docs-only"
                size="small"
                inputClassName="font-mono text-caption font-normal [direction:ltr]"
                isRequired
                isDisabled={creating}
                value={newId}
                onChange={setNewId}
              />

              <TextField
                label="Name"
                placeholder="Docs Only Context"
                size="small"
                isRequired
                isDisabled={creating}
                value={newName}
                onChange={setNewName}
              />

              <TextField
                label="Description"
                placeholder="Optional summary"
                size="small"
                isDisabled={creating}
                value={newDescription}
                onChange={setNewDescription}
              />

              {createError && (
                <p
                  role="alert"
                  className="rounded-control border border-fail bg-fail/8 px-2.5 py-1.5 text-caption font-normal text-fail"
                >
                  {createError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  variant="secondary"
                  size="tiny"
                  isDisabled={creating}
                  onPress={() => {
                    setIsCreating(false);
                    setCreateError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="tiny"
                  isDisabled={creating}
                  onPress={() => void handleCreatePolicy()}
                >
                  {creating ? "Creating…" : "Create Draft"}
                </Button>
              </div>
            </div>
          )}

          <Segmented<ScopeFilter>
            label="Filter policies by scope"
            isWide
            value={scopeFilter}
            options={[
              { id: "all", label: "All" },
              { id: "global", label: "Global" },
              { id: "workspace", label: "Workspace" },
            ]}
            onChange={setScopeFilter}
          />

          <SearchField
            label="Filter policies"
            placeholder="Search policies…"
            size="small"
            value={searchQuery}
            onChange={setSearchQuery}
          />
        </div>

        <div className="relative min-h-0 flex-1">
          <div
            onScroll={listFade.onScroll}
            className="h-full overflow-y-auto p-3"
          >
            {loadingPolicies ? (
              <div className="flex items-center justify-center gap-2 py-8 text-compact font-normal text-ink-soft">
                <Spinner size="small" label="Loading policies" />
                <span>Loading policies…</span>
              </div>
            ) : policiesError ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-panel border border-fail bg-fail/8 p-3 text-caption font-normal text-fail"
              >
                <span>{policiesError}</span>
                <Button
                  variant="secondary"
                  size="tiny"
                  onPress={() => void refreshPolicies()}
                >
                  Retry
                </Button>
              </div>
            ) : filteredPolicies.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-panel border border-dashed border-line bg-ground px-4 py-8 text-center">
                <RiFileList3Line
                  className="size-6 text-ink-soft"
                  aria-hidden
                />
                <p className="text-compact text-ink">
                  {policies.length === 0
                    ? "No context policies yet"
                    : "No policies match this filter"}
                </p>
                <p className="text-caption font-normal text-ink-soft">
                  {policies.length === 0
                    ? "Create a reusable policy to standardize mounted files, exclusions, and repo write targets."
                    : "Try clearing your search or switching scope filter."}
                </p>
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {filteredPolicies.map((summary) => {
                  const key = policyCompositeKey(summary.scope, summary.id);
                  const isSelected =
                    selectedKey?.scope === summary.scope &&
                    selectedKey?.id === summary.id;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => handleSelectPolicy(summary)}
                        aria-pressed={isSelected}
                        className={cx(
                          "flex w-full cursor-pointer flex-col gap-1.5 rounded-panel border p-3 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink",
                          isSelected
                            ? "border-ink/35 bg-ground"
                            : "border-transparent bg-transparent hover:bg-ink/6",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-label text-ink">
                              {summary.name}
                            </div>
                            <div
                              dir="ltr"
                              className="truncate font-mono text-micro font-normal text-ink-soft"
                            >
                              {summary.id}
                            </div>
                          </div>
                          <Tag
                            tone={summary.scope === "global" ? "outline" : "soft"}
                            className="shrink-0 gap-1 rounded-md px-1.5 py-0.5"
                          >
                            {summary.scope === "global" ? (
                              <RiGlobalLine className="size-3" aria-hidden />
                            ) : (
                              <RiGitBranchLine className="size-3" aria-hidden />
                            )}
                            <span>{summary.scope}</span>
                          </Tag>
                        </div>

                        {summary.description && (
                          <p className="line-clamp-1 text-caption font-normal text-ink-soft">
                            {summary.description}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5">
                          {summary.latest_version !== null && (
                            <Tag
                              className="rounded-md px-1.5 py-0.5 font-mono"
                            >
                              v{summary.latest_version}
                            </Tag>
                          )}
                          {summary.has_draft && (
                            <Tag
                              tone="strong"
                              className="rounded-md px-1.5 py-0.5"
                            >
                              draft
                            </Tag>
                          )}
                          {summary.latest_version === null && !summary.has_draft && (
                            <Tag
                              tone="outline"
                              className="rounded-md px-1.5 py-0.5"
                            >
                              unversioned
                            </Tag>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <ScrollFade
            progress={listFade.progress}
          />
        </div>
      </aside>

      {/* Right Policy Draft Editor */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ground">
        {!selectedKey ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-2 rounded-panel border border-dashed border-line bg-surface p-8 text-center">
              <RiShieldCheckLine
                className="size-8 text-ink-soft"
                aria-hidden
              />
              <h3 className="text-title text-ink">
                Select a context policy
              </h3>
              <p className="text-compact font-normal text-ink-soft">
                Choose a global or workspace policy from the sidebar to inspect and edit its draft, or click{" "}
                <span className="text-compact text-ink">
                  New Policy
                </span>{" "}
                to create one.
              </p>
            </div>
          </div>
        ) : loadingDraft ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-body text-ink-soft">
            <Spinner size="medium" label="Loading policy draft" />
            <span>Loading draft…</span>
          </div>
        ) : draftError || !draft ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div
              role="alert"
              className="flex max-w-lg flex-col gap-3 rounded-panel border border-fail bg-fail/8 p-6 text-fail"
            >
              <div className="flex items-center gap-2 text-heading">
                <RiErrorWarningLine className="size-5 shrink-0" aria-hidden />
                <span>Could not load policy draft</span>
              </div>
              <p className="text-compact font-normal">
                {draftError ?? "Policy draft was not returned by the server."}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiRefreshLine}
                  onPress={() => void loadPolicyDraftFor(selectedKey)}
                >
                  Retry
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Sticky Draft / Publish Bar */}
            <div className="shrink-0 border-b border-line bg-surface px-6 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h2 className="truncate text-title text-ink">
                    {draft.name || draft.id}
                  </h2>
                  <span
                    dir="ltr"
                    className="rounded-md bg-ground px-2 py-0.5 font-mono text-caption text-ink-soft"
                  >
                    {draft.scope}:{draft.id}
                  </span>
                  <Tag tone="strong" className="rounded-md px-1.5 py-0.5">
                    draft
                  </Tag>
                  {selectedSummary?.latest_version !== null &&
                    selectedSummary?.latest_version !== undefined && (
                      <Tag
                        className="rounded-md px-1.5 py-0.5 font-mono"
                      >
                        latest v{selectedSummary.latest_version}
                      </Tag>
                    )}
                  {isPolicyDirty && (
                    <Tag
                      tone="strong"
                      className="rounded-md px-1.5 py-0.5"
                    >
                      Unsaved changes
                    </Tag>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isPolicyDirty && (
                    <Button
                      variant="quiet"
                      size="small"
                      icon={RiArrowGoBackLine}
                      isDisabled={busyPolicy}
                      onPress={handleRevertDraft}
                    >
                      Revert
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="small"
                    icon={RiSaveLine}
                    isDisabled={busyPolicy || !isPolicyDirty}
                    onPress={() => void handleSaveDraft()}
                  >
                    {savingDraft ? "Saving…" : "Save Draft"}
                  </Button>
                  <Button
                    variant="primary"
                    size="small"
                    icon={RiUploadCloudLine}
                    isDisabled={busyPolicy}
                    onPress={() => void handlePublish()}
                  >
                    {publishing ? "Publishing…" : "Publish New Version"}
                  </Button>
                </div>
              </div>

              {policyFeedback && (
                <div className="mt-3">
                  <FeedbackBanner
                    feedback={policyFeedback}
                    onDismiss={() => setPolicyFeedback(null)}
                  />
                </div>
              )}
            </div>

            {/* Scrollable Editor Content */}
            <div className="relative min-h-0 flex-1">
              <div
                onScroll={editorFade.onScroll}
                className="h-full overflow-y-auto px-6 py-5"
              >
                <div className="mx-auto flex max-w-4xl flex-col gap-5 pb-8">
                  {/* Metadata */}
                  <section className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-heading text-ink">
                        Policy Details
                      </h3>
                      {draft.updated_at && (
                        <span className="text-caption font-normal text-ink-soft">
                          Updated {formatTimestamp(draft.updated_at)}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <TextField
                        label="Name"
                        placeholder="Context Policy Name"
                        isRequired
                        isDisabled={busyPolicy}
                        value={draft.name}
                        onChange={(name) =>
                          setDraft((prev) => (prev ? { ...prev, name } : prev))
                        }
                      />
                      <div className="flex flex-col gap-1">
                        <span className="text-caption text-ink-soft">
                          Published Versions
                        </span>
                        <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-control border border-line bg-ground px-2.5 py-1.5">
                          {selectedSummary && selectedSummary.versions.length > 0 ? (
                            selectedSummary.versions.map((ver) => (
                              <Tag
                                key={ver}
                                className="rounded-md px-1.5 py-0.5 font-mono"
                              >
                                v{ver}
                              </Tag>
                            ))
                          ) : (
                            <span className="text-caption font-normal text-ink-soft">
                              No published versions yet (immutable snapshots are created on publish).
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <TextField
                      label="Description"
                      placeholder="Describe when workflows should attach this context policy…"
                      rows={2}
                      growsWithText
                      isDisabled={busyPolicy}
                      value={draft.description}
                      onChange={(description) =>
                        setDraft((prev) =>
                          prev ? { ...prev, description } : prev,
                        )
                      }
                    />
                  </section>

                  {/* Mount Sources */}
                  <SourceListEditor
                    title="Mounted Sources (mount)"
                    description="Eagerly resolved and attached to the node context snapshot when an attempt starts."
                    entries={buffers.mount}
                    onChangeEntries={(mount) =>
                      setBuffers((prev) => ({ ...prev, mount }))
                    }
                    addLabel="Add Mount Source"
                    emptyText="No mounted sources configured."
                    disabled={busyPolicy}
                  />

                  {/* Reference Sources */}
                  <SourceListEditor
                    title="Reference Sources (reference)"
                    description="Allowlisted for on-demand retrieval during execution via icm_read_reference."
                    entries={buffers.reference}
                    onChangeEntries={(reference) =>
                      setBuffers((prev) => ({ ...prev, reference }))
                    }
                    addLabel="Add Reference Source"
                    emptyText="No reference sources configured."
                    disabled={busyPolicy}
                  />

                  {/* Soft Exclusions */}
                  <section className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <h3 className="text-heading text-ink">
                          Soft Exclusions (exclude)
                        </h3>
                        <Tag tone="outline">
                          {draft.exclude.length}
                        </Tag>
                      </div>
                      <p className="text-compact font-normal text-ink-soft">
                        Default exclusion patterns composed into node snapshots.
                      </p>
                    </div>

                    <StringListEditor
                      ariaLabel="Add soft exclusion pattern"
                      items={draft.exclude}
                      onChange={(exclude) =>
                        setDraft((prev) => (prev ? { ...prev, exclude } : prev))
                      }
                      placeholder="e.g. docs/archive/** or *.tmp"
                      emptyText="No soft exclusions configured."
                      tone="soft"
                      disabled={busyPolicy}
                    />
                  </section>

                  {/* Immutable Hard Exclusions */}
                  <section className="flex flex-col gap-4 rounded-panel border border-fail bg-surface p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <RiLockLine
                            className="size-4 shrink-0 text-fail"
                            aria-hidden
                          />
                          <h3 className="text-heading text-ink">
                            Hard Exclusions (hard_exclude)
                          </h3>
                          <Tag
                            tone="fail"
                            className="gap-1 rounded-md px-2 py-0.5"
                          >
                            <RiLockLine className="size-3" aria-hidden />
                            <span>Immutable — cannot be overridden by nodes or merge</span>
                          </Tag>
                        </div>
                        <p className="text-compact font-normal text-ink-soft">
                          Strictly enforced during snapshot resolution, reference reads, and merge checks. Child policies and node overrides can never re-include matching paths.
                        </p>
                      </div>
                    </div>

                    <StringListEditor
                      ariaLabel="Add hard exclusion pattern"
                      items={draft.hard_exclude}
                      onChange={(hard_exclude) =>
                        setDraft((prev) =>
                          prev ? { ...prev, hard_exclude } : prev,
                        )
                      }
                      placeholder="e.g. .env, **/*.pem, secrets/**"
                      emptyText="No hard exclusions configured."
                      tone="fail"
                      disabled={busyPolicy}
                    />
                  </section>

                  {/* Target Access Rules */}
                  <section className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <h3 className="text-heading text-ink">
                            Target Access Rules (targets)
                          </h3>
                          <Tag tone="outline">
                            {buffers.targets.length}
                          </Tag>
                        </div>
                        <p className="text-compact font-normal text-ink-soft">
                          Repository write-scope boundaries enforced by task diff and merge gates.
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="small"
                        icon={RiAddLine}
                        isDisabled={busyPolicy}
                        onPress={handleAddTargetRule}
                      >
                        Add Target Rule
                      </Button>
                    </div>

                    {buffers.targets.length === 0 ? (
                      <p className="rounded-card border border-dashed border-line bg-ground px-3.5 py-3 text-compact font-normal text-ink-soft">
                        No repository target access rules configured.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {buffers.targets.map(({ key, value: rule }, idx) => {
                          const mode: TargetAccessMode = rule.mode ?? "read_only";
                          return (
                            <div
                              key={key}
                              className="flex flex-col gap-4 rounded-panel border border-line bg-ground p-4"
                            >
                              <div className="flex flex-wrap items-end justify-between gap-3">
                                <TextField
                                  label="Repository"
                                  placeholder="backend"
                                  size="small"
                                  inputClassName="font-mono text-caption font-normal [direction:ltr]"
                                  className="min-w-48 flex-1"
                                  isDisabled={busyPolicy}
                                  value={rule.repo}
                                  onChange={(repo) =>
                                    updateTargetRule(key, (prev) => ({
                                      ...prev,
                                      repo,
                                    }))
                                  }
                                />

                                <div className="flex items-center gap-2">
                                  <Segmented<TargetAccessMode>
                                    label={`Target rule ${idx + 1} access mode`}
                                    size="small"
                                    value={mode}
                                    isDisabled={busyPolicy}
                                    options={[
                                      { id: "read_only", label: "read_only" },
                                      { id: "read_write", label: "read_write" },
                                    ]}
                                    onChange={(nextMode) => updateTargetRule(key, (prev) => ({ ...prev, mode: nextMode }))}
                                  />

                                  <IconButton
                                    variant="quiet"
                                    size="small"
                                    icon={RiDeleteBinLine}
                                    label={`Remove target rule ${idx + 1}`}
                                    isDisabled={busyPolicy}
                                    onPress={() => removeTargetRule(key)}
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                <div className="flex flex-col gap-1.5">
                                  <span className="text-caption text-ink-soft">
                                    Allowed Paths (allowed_paths)
                                  </span>
                                  <StringListEditor
                                    ariaLabel={`Target rule ${idx + 1} allowed path`}
                                    items={rule.allowed_paths}
                                    onChange={(allowed_paths) =>
                                      updateTargetRule(key, (prev) => ({
                                        ...prev,
                                        allowed_paths,
                                      }))
                                    }
                                    placeholder="e.g. crates/**, src/**"
                                    emptyText="No explicit allowed paths (unrestricted within repo)."
                                    tone="outline"
                                    disabled={busyPolicy}
                                  />
                                </div>

                                <div className="flex flex-col gap-1.5">
                                  <span className="text-caption text-ink-soft">
                                    Excluded Paths (excluded_paths)
                                  </span>
                                  <StringListEditor
                                    ariaLabel={`Target rule ${idx + 1} excluded path`}
                                    items={rule.excluded_paths}
                                    onChange={(excluded_paths) =>
                                      updateTargetRule(key, (prev) => ({
                                        ...prev,
                                        excluded_paths,
                                      }))
                                    }
                                    placeholder="e.g. src/generated/**"
                                    emptyText="No excluded paths for this target."
                                    tone="soft"
                                    disabled={busyPolicy}
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Instruction Constraints */}
                  <section className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <h3 className="text-heading text-ink">
                          Instruction Constraints
                        </h3>
                        <Tag tone="outline">
                          {draft.instruction_constraints.length}
                        </Tag>
                      </div>
                      <p className="text-compact font-normal text-ink-soft">
                        Guardrail directives merged into the node snapshot alongside prompt instructions.
                      </p>
                    </div>

                    <StringListEditor
                      ariaLabel="Add instruction constraint"
                      items={draft.instruction_constraints}
                      onChange={(instruction_constraints) =>
                        setDraft((prev) =>
                          prev ? { ...prev, instruction_constraints } : prev,
                        )
                      }
                      placeholder="e.g. Do not modify database migrations"
                      emptyText="No instruction constraints configured."
                      mono={false}
                      tone="soft"
                      disabled={busyPolicy}
                    />
                  </section>
                </div>
              </div>
              <ScrollFade
                progress={editorFade.progress}
                on="ground"
              />
            </div>
          </>
        )}
      </div>
    </div>
  );

  const actorsPanel = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ground">
      {/* Action Bar */}
      <div className="shrink-0 border-b border-line bg-surface px-6 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-title text-ink">
              Participants &amp; Roles (actors.yaml)
            </h2>
            <Tag
              tone="strong"
              className="gap-1.5 rounded-md px-2 py-0.5"
            >
              <RiInformationLine className="size-3.5 shrink-0" aria-hidden />
              <span>Local Advisory Roles (v1 — documentary provenance, not RBAC)</span>
            </Tag>
            {isActorsDirty && (
              <Tag
                tone="strong"
                className="rounded-md px-1.5 py-0.5"
              >
                Unsaved changes
              </Tag>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isActorsDirty && (
              <Button
                variant="quiet"
                size="small"
                icon={RiArrowGoBackLine}
                isDisabled={savingActors}
                onPress={handleRevertActors}
              >
                Revert
              </Button>
            )}
            <Button
              variant="secondary"
              size="small"
              icon={RiAddLine}
              isDisabled={loadingActors || savingActors}
              onPress={handleAddActor}
            >
              Add Actor
            </Button>
            <Button
              variant="primary"
              size="small"
              icon={RiSaveLine}
              isDisabled={loadingActors || savingActors || !isActorsDirty}
              onPress={() => void handleSaveActors()}
            >
              {savingActors ? "Saving…" : "Save Actors"}
            </Button>
          </div>
        </div>

        {actorsFeedback && (
          <div className="mt-3">
            <FeedbackBanner
              feedback={actorsFeedback}
              onDismiss={() => setActorsFeedback(null)}
            />
          </div>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        <div
          onScroll={actorsFade.onScroll}
          className="h-full overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto flex max-w-4xl flex-col gap-5 pb-8">
            {/* Honest v1 Advisory Notice */}
            <div className="flex items-start gap-3 rounded-panel border border-line bg-ink/6 p-4 text-ink">
              <RiInformationLine
                className="mt-0.5 size-5 shrink-0"
                aria-hidden
              />
              <div className="flex flex-col gap-1">
                <p className="text-label">
                  Local Advisory Roles (v1 — documentary provenance, not RBAC)
                </p>
                <p className="text-compact font-normal">
                  In v1 there is no multi-user authentication server. Entries in{" "}
                  <code className="font-mono text-caption">actors.yaml</code>{" "}
                  are always saved with enforcement{" "}
                  <code className="font-mono text-caption">advisory_local</code>{" "}
                  and record who approved or revised nodes for local audit history.
                </p>
              </div>
            </div>

            {/* Default Actor Local Preference */}
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-panel border border-line-strong bg-surface p-5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <h3 className="text-heading text-ink">
                  Default Actor (this browser)
                </h3>
                <p className="text-compact font-normal text-ink-soft">
                  Local UI convenience stored in browser storage for pre-filling governance actions; not written into{" "}
                  <code className="font-mono text-caption">actors.yaml</code>.
                </p>
              </div>

              <Select
                label="Default actor"
                isLabelHidden
                placeholder="No default selected"
                size="small"
                value={defaultActorId ?? NO_DEFAULT_ACTOR}
                isDisabled={loadingActors || plainActors.every((a) => !a.id.trim())}
                options={[
                  { id: NO_DEFAULT_ACTOR, label: "None" },
                  ...plainActors
                    .filter((a) => a.id.trim().length > 0)
                    .map((a) => ({ id: a.id, label: a.name.trim() ? `${a.name} (${a.id})` : a.id })),
                ]}
                onChange={(id) => handleSelectDefaultActor(id === NO_DEFAULT_ACTOR ? null : id)}
                className="min-w-52"
              />
            </section>

            {/* Actor Directory List */}
            {loadingActors ? (
              <div className="flex items-center justify-center gap-2 rounded-panel border border-line-strong bg-surface py-12 text-body text-ink-soft">
                <Spinner size="medium" label="Loading actors" />
                <span>Loading actors.yaml…</span>
              </div>
            ) : actorsError ? (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-panel border border-fail bg-fail/8 p-5 text-fail"
              >
                <p className="text-label">{actorsError}</p>
                <div>
                  <Button
                    variant="secondary"
                    size="small"
                    icon={RiRefreshLine}
                    onPress={() => void refreshActors()}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : actors.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-panel border border-dashed border-line bg-surface px-6 py-10 text-center">
                <RiUserLine
                  className="size-8 text-ink-soft"
                  aria-hidden
                />
                <div className="flex flex-col gap-1">
                  <h3 className="text-heading text-ink">
                    No local actors defined
                  </h3>
                  <p className="text-compact font-normal text-ink-soft">
                    Add local human or reviewer profiles with advisory roles for documentary provenance.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiAddLine}
                  onPress={handleAddActor}
                >
                  Add First Actor
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {actors.map(({ key, value: actor }, idx) => {
                  const isDefault =
                    actor.id.trim().length > 0 && defaultActorId === actor.id.trim();
                  return (
                    <section
                      key={key}
                      className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <RiUserLine
                            className="size-4 shrink-0 text-ink-soft"
                            aria-hidden
                          />
                          <span className="truncate text-heading text-ink">
                            {actor.name.trim() || actor.id.trim() || `Actor ${idx + 1}`}
                          </span>
                          {isDefault && (
                            <Tag
                              tone="outline"
                              className="rounded-md px-1.5 py-0.5"
                            >
                              Default
                            </Tag>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            variant={isDefault ? "secondary" : "quiet"}
                            size="tiny"
                            icon={isDefault ? RiStarFill : RiStarLine}
                            isDisabled={savingActors || !actor.id.trim()}
                            onPress={() =>
                              handleSelectDefaultActor(isDefault ? null : actor.id)
                            }
                          >
                            {isDefault ? "Default Actor" : "Set Default"}
                          </Button>
                          <IconButton
                            variant="quiet"
                            size="tiny"
                            icon={RiDeleteBinLine}
                            label={`Remove actor ${actor.name || actor.id || idx + 1}`}
                            isDisabled={savingActors}
                            onPress={() => removeActor(key)}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <TextField
                          label="Actor ID"
                          placeholder="alice"
                          size="small"
                          inputClassName="font-mono text-caption font-normal [direction:ltr]"
                          isRequired
                          isDisabled={savingActors}
                          value={actor.id}
                          onChange={(id) => updateActor(key, { id })}
                        />
                        <TextField
                          label="Display Name"
                          placeholder="Alice Engineer"
                          size="small"
                          isRequired
                          isDisabled={savingActors}
                          value={actor.name}
                          onChange={(name) => updateActor(key, { name })}
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-caption text-ink-soft">
                          Advisory Roles
                        </span>
                        <StringListEditor
                          ariaLabel={`Actor ${idx + 1} advisory role`}
                          items={actor.roles}
                          onChange={(roles) => updateActor(key, { roles })}
                          placeholder="e.g. tech_lead, reviewer, owner"
                          emptyText="No advisory roles assigned."
                          mono
                          tone="outline"
                          disabled={savingActors}
                        />
                      </div>

                      <TextField
                        label="Description"
                        placeholder="Optional notes on responsibilities or scope…"
                        rows={2}
                        growsWithText
                        size="small"
                        isDisabled={savingActors}
                        value={actor.description}
                        onChange={(description) => updateActor(key, { description })}
                      />
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        <ScrollFade
          progress={actorsFade.progress}
          on="ground"
        />
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Top Header */}
      <header className="shrink-0 px-6 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="text-title text-ink">
              Context Policies &amp; Actors
            </h1>
            <p className="text-compact font-normal text-ink-soft">
              Reusable context policy definitions, immutable hard exclusions, and local actor provenance for{" "}
              <span dir="ltr" className="font-mono text-caption text-ink">
                {workspaceId || "Global library"}
              </span>
              .
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            icon={RiRefreshLine}
            isDisabled={loadingPolicies || loadingActors || busyPolicy || savingActors}
            onPress={handleRefreshAll}
          >
            Refresh
          </Button>
        </div>
      </header>

      <Tabs<ViewTab>
        label="Policy library sections"
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          {
            id: "policies",
            label: "Context Policies",
            icon: RiShieldLine,
            count: policies.length,
            content: policiesPanel,
          },
          {
            id: "actors",
            label: hasWorkspace ? "Participants & Roles (actors.yaml)" : "Participants & Roles (requires workspace)",
            icon: RiTeamLine,
            count: actors.length,
            content: hasWorkspace ? actorsPanel : (
              <EmptyState title="Participants & roles need a workspace" icon={RiTeamLine}>
                Actors are kept in a workspace’s actors.yaml. Open a workspace to edit them.
              </EmptyState>
            ),
          },
        ]}
      />
    </div>
  );
}
