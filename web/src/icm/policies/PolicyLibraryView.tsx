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
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { SearchField } from "@/components/base/search-field/search-field";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control";
import { Select, SelectItem } from "@/components/base/select/select";
import { Spinner } from "@/components/base/spinner/spinner";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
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

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

type ViewTab = "policies" | "actors";
type ScopeFilter = "all" | PolicyScope;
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
        "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-body-2-regular",
        isError
          ? "border-border-error-default bg-notification-error-background text-notification-error-foreground"
          : "border-separator-border bg-notification-success-background text-notification-success-foreground",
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
      <Button
        variant="ghost"
        size="xs"
        iconOnly
        leadingIcon={RiCloseLine}
        aria-label="Dismiss message"
        onClick={onDismiss}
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
  chipColor = "soft",
  ariaLabel,
  disabled = false,
}: {
  items: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  addLabel?: string;
  emptyText: string;
  mono?: boolean;
  chipColor?: "soft" | "rose" | "yellow" | "blue" | "neutral";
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
        <Input
          aria-label={ariaLabel}
          placeholder={placeholder}
          size="small"
          inputDir={mono ? "ltr" : undefined}
          className="min-w-0 flex-1"
          inputClassName={mono ? "font-mono text-caption-1-regular" : undefined}
          value={draft}
          isDisabled={disabled}
          onChange={setDraft}
        />
        <Button
          variant="secondary"
          size="small"
          leadingIcon={RiAddLine}
          disabled={disabled || !draft.trim()}
          onClick={addCurrent}
        >
          {addLabel}
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-separator-border bg-background-secondary-default px-3 py-2 text-caption-1-regular text-text-tertiary">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${ariaLabel} items`}>
          {items.map((item) => (
            <li key={item}>
              <Chip
                variant="caption"
                color={chipColor}
                className="gap-1.5 rounded-lg px-2 py-1"
              >
                <span
                  dir={mono ? "ltr" : undefined}
                  className={cx(
                    "break-all",
                    mono ? "font-mono text-caption-1-medium" : "text-caption-1-medium",
                  )}
                >
                  {item}
                </span>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remove ${item}`}
                    onClick={() => onChange(items.filter((entry) => entry !== item))}
                    className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm opacity-75 outline-none transition-opacity duration-150 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  >
                    <RiCloseLine className="size-3.5" aria-hidden />
                  </button>
                )}
              </Chip>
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
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-headline-semibold text-text-primary">{title}</h3>
            <Chip variant="caption" color="neutral">
              {entries.length}
            </Chip>
          </div>
          <p className="text-body-2-regular text-text-secondary">{description}</p>
        </div>
        <Button
          variant="secondary"
          size="small"
          leadingIcon={RiAddLine}
          disabled={disabled}
          onClick={handleAdd}
        >
          {addLabel}
        </Button>
      </div>

      {entries.length === 0 ? (
        <p className="rounded-xl border border-dashed border-separator-border bg-background-secondary-default px-3.5 py-3 text-body-2-regular text-text-tertiary">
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
                className="flex flex-col gap-3 rounded-2xl border border-separator-border bg-background-secondary-default p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      aria-label={`${title} source ${idx + 1} kind`}
                      size="sm"
                      selectedKey={source.kind}
                      isDisabled={disabled}
                      onSelectionChange={(selected) => {
                        if (selected == null) return;
                        const nextKind = String(selected) as SourceKind;
                        updateAt(key, (prev) => convertSourceKind(prev, nextKind));
                      }}
                      className="min-w-40"
                    >
                      {kindOptions.map((kind) => (
                        <SelectItem key={kind} id={kind}>
                          {SOURCE_KIND_LABELS[kind]}
                        </SelectItem>
                      ))}
                    </Select>

                    <SegmentedControl
                      aria-label={`${title} source ${idx + 1} resolution mode`}
                      selectedKeys={[mode]}
                      isDisabled={disabled}
                      onSelectionChange={(keys) => {
                        const first = Array.from(keys)[0];
                        if (
                          first === "live_with_hash_check" ||
                          first === "captured_copy"
                        ) {
                          updateAt(key, (prev) => ({
                            ...prev,
                            resolution_mode: first,
                          }));
                        }
                      }}
                    >
                      <SegmentedControlItem id="live_with_hash_check">
                        LiveWithHashCheck
                      </SegmentedControlItem>
                      <SegmentedControlItem id="captured_copy">
                        CapturedCopy
                      </SegmentedControlItem>
                    </SegmentedControl>
                  </div>

                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    leadingIcon={RiDeleteBinLine}
                    aria-label={`Remove ${title} source ${idx + 1}`}
                    disabled={disabled}
                    onClick={() => removeKey(key)}
                  />
                </div>

                {source.kind === "workspace_file" && (
                  <Input
                    label="Workspace Path"
                    placeholder="docs/architecture.md"
                    size="small"
                    inputDir="ltr"
                    inputClassName="font-mono text-caption-1-regular"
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
                  <Input
                    label="Work Item Path"
                    placeholder="brief.md"
                    size="small"
                    inputDir="ltr"
                    inputClassName="font-mono text-caption-1-regular"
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
                    <Input
                      label="Producer Node ID"
                      placeholder="design"
                      size="small"
                      inputDir="ltr"
                      inputClassName="font-mono text-caption-1-regular"
                      isDisabled={disabled}
                      value={source.node_id}
                      onChange={(node_id) =>
                        updateAt(key, (prev) =>
                          prev.kind === "node_artifact" ? { ...prev, node_id } : prev,
                        )
                      }
                    />
                    <Input
                      label="Artifact Path"
                      placeholder="spec.md"
                      size="small"
                      inputDir="ltr"
                      inputClassName="font-mono text-caption-1-regular"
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
                    <Input
                      label="Repository"
                      placeholder="backend"
                      size="small"
                      inputDir="ltr"
                      inputClassName="font-mono text-caption-1-regular"
                      isDisabled={disabled}
                      value={source.repo}
                      onChange={(repo) =>
                        updateAt(key, (prev) =>
                          prev.kind === "repo_file" ? { ...prev, repo } : prev,
                        )
                      }
                    />
                    <Input
                      label="File Path"
                      placeholder="README.md"
                      size="small"
                      inputDir="ltr"
                      inputClassName="font-mono text-caption-1-regular"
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
                    <Input
                      label="Inline Note Name"
                      placeholder="guidelines"
                      size="small"
                      inputDir="ltr"
                      inputClassName="font-mono text-caption-1-regular"
                      isDisabled={disabled}
                      value={source.name}
                      onChange={(name) =>
                        updateAt(key, (prev) =>
                          prev.kind === "inline_note" ? { ...prev, name } : prev,
                        )
                      }
                    />
                    <Textarea
                      label="Content"
                      rows={3}
                      autoResize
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

  return (
    <Tabs
      selectedKey={activeTab}
      onSelectionChange={(key) => setActiveTab(String(key) as ViewTab)}
      className="flex h-full min-h-0 flex-col gap-0 bg-background-full"
    >
      {/* Top Header */}
      <header className="shrink-0 border-b border-separator-border bg-background-primary-default px-6 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="text-title-2-semibold text-text-primary">
              Context Policies &amp; Actors
            </h1>
            <p className="text-body-2-regular text-text-secondary">
              Reusable context policy definitions, immutable hard exclusions, and local actor provenance for{" "}
              <span dir="ltr" className="font-mono text-caption-1-medium text-text-primary">
                {workspaceId || "Global library"}
              </span>
              .
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiRefreshLine}
            disabled={loadingPolicies || loadingActors || busyPolicy || savingActors}
            onClick={handleRefreshAll}
          >
            Refresh
          </Button>
        </div>

        <TabList aria-label="Policy library sections">
          <Tab id="policies" icon={RiShieldLine} count={policies.length}>
            Context Policies
          </Tab>
          <Tab id="actors" icon={RiTeamLine} count={actors.length} isDisabled={!hasWorkspace}>
            Participants &amp; Roles{hasWorkspace ? " (actors.yaml)" : " (requires workspace)"}
          </Tab>
        </TabList>
      </header>

      {/* Tab 1: Reusable Context Policies */}
      <TabPanel
        id="policies"
        className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
      >
        {/* Left Sidebar */}
        <aside className="flex max-h-80 w-full shrink-0 flex-col border-b border-separator-border bg-background-primary-default md:max-h-none md:w-80 md:border-e md:border-b-0">
          <div className="flex shrink-0 flex-col gap-3 border-b border-separator-border p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-headline-semibold text-text-primary">Policies</h2>
              <Button
                variant={isCreating ? "secondary" : "primary"}
                size="small"
                leadingIcon={isCreating ? RiCloseLine : RiAddLine}
                onClick={() => {
                  setIsCreating((prev) => !prev);
                  setCreateError(null);
                }}
              >
                {isCreating ? "Cancel" : "New Policy"}
              </Button>
            </div>

            {isCreating && (
              <div
                className="flex flex-col gap-2.5 rounded-2xl border border-border-button-default bg-background-secondary-default p-3"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setIsCreating(false);
                    setCreateError(null);
                  }
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-caption-1-semibold text-text-primary">
                    Create Policy Draft
                  </span>
                </div>

                <Select
                  label="Scope"
                  size="sm"
                  selectedKey={newScope}
                  isDisabled={creating}
                  onSelectionChange={(key) => {
                    if (key === "global" || key === "workspace") setNewScope(key);
                  }}
                >
                  <SelectItem id="workspace" isDisabled={!hasWorkspace}>Workspace</SelectItem>
                  <SelectItem id="global">Global</SelectItem>
                </Select>

                <Input
                  label="Policy ID"
                  placeholder="docs-only"
                  size="small"
                  inputDir="ltr"
                  inputClassName="font-mono text-caption-1-regular"
                  isRequired
                  isDisabled={creating}
                  value={newId}
                  onChange={setNewId}
                />

                <Input
                  label="Name"
                  placeholder="Docs Only Context"
                  size="small"
                  isRequired
                  isDisabled={creating}
                  value={newName}
                  onChange={setNewName}
                />

                <Input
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
                    className="rounded-lg border border-border-error-default bg-notification-error-background px-2.5 py-1.5 text-caption-1-regular text-notification-error-foreground"
                  >
                    {createError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={creating}
                    onClick={() => {
                      setIsCreating(false);
                      setCreateError(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={creating}
                    onClick={() => void handleCreatePolicy()}
                  >
                    {creating ? "Creating…" : "Create Draft"}
                  </Button>
                </div>
              </div>
            )}

            <SegmentedControl
              aria-label="Filter policies by scope"
              selectedKeys={[scopeFilter]}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0];
                if (first === "all" || first === "global" || first === "workspace") {
                  setScopeFilter(first);
                }
              }}
              className="w-full"
            >
              <SegmentedControlItem id="all" className="flex-1">
                All
              </SegmentedControlItem>
              <SegmentedControlItem id="global" className="flex-1">
                Global
              </SegmentedControlItem>
              <SegmentedControlItem id="workspace" className="flex-1">
                Workspace
              </SegmentedControlItem>
            </SegmentedControl>

            <SearchField
              aria-label="Filter policies"
              placeholder="Search policies…"
              size="small"
              shape="rounded"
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
                <div className="flex items-center justify-center gap-2 py-8 text-body-2-regular text-text-tertiary">
                  <Spinner size="sm" aria-label="Loading policies" />
                  <span>Loading policies…</span>
                </div>
              ) : policiesError ? (
                <div
                  role="alert"
                  className="flex flex-col gap-2 rounded-2xl border border-border-error-default bg-notification-error-background p-3 text-caption-1-regular text-notification-error-foreground"
                >
                  <span>{policiesError}</span>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => void refreshPolicies()}
                  >
                    Retry
                  </Button>
                </div>
              ) : filteredPolicies.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-separator-border bg-background-secondary-default px-4 py-8 text-center">
                  <RiFileList3Line
                    className="size-6 text-foreground-icon-tertiary"
                    aria-hidden
                  />
                  <p className="text-body-2-medium text-text-primary">
                    {policies.length === 0
                      ? "No context policies yet"
                      : "No policies match this filter"}
                  </p>
                  <p className="text-caption-1-regular text-text-tertiary">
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
                            "flex w-full cursor-pointer flex-col gap-1.5 rounded-2xl border p-3 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                            isSelected
                              ? "border-border-button-hover bg-background-secondary-default"
                              : "border-transparent bg-transparent hover:bg-background-secondary-hover",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-body-medium text-text-primary">
                                {summary.name}
                              </div>
                              <div
                                dir="ltr"
                                className="truncate font-mono text-caption-2-regular text-text-tertiary"
                              >
                                {summary.id}
                              </div>
                            </div>
                            <Chip
                              variant="caption"
                              color={summary.scope === "global" ? "blue" : "soft"}
                              className="shrink-0 gap-1 rounded-md px-1.5 py-0.5"
                            >
                              {summary.scope === "global" ? (
                                <RiGlobalLine className="size-3" aria-hidden />
                              ) : (
                                <RiGitBranchLine className="size-3" aria-hidden />
                              )}
                              <span>{summary.scope}</span>
                            </Chip>
                          </div>

                          {summary.description && (
                            <p className="line-clamp-1 text-caption-1-regular text-text-secondary">
                              {summary.description}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5">
                            {summary.latest_version !== null && (
                              <Chip
                                variant="caption"
                                color="lime"
                                className="rounded-md px-1.5 py-0.5 font-mono"
                              >
                                v{summary.latest_version}
                              </Chip>
                            )}
                            {summary.has_draft && (
                              <Chip
                                variant="caption"
                                color="yellow"
                                className="rounded-md px-1.5 py-0.5"
                              >
                                draft
                              </Chip>
                            )}
                            {summary.latest_version === null && !summary.has_draft && (
                              <Chip
                                variant="caption"
                                color="neutral"
                                className="rounded-md px-1.5 py-0.5"
                              >
                                unversioned
                              </Chip>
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
              surfaceClassName="from-background-primary-default"
            />
          </div>
        </aside>

        {/* Right Policy Draft Editor */}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-full">
          {!selectedKey ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="flex max-w-md flex-col items-center gap-2 rounded-3xl border border-dashed border-separator-border bg-background-primary-default p-8 text-center">
                <RiShieldCheckLine
                  className="size-8 text-foreground-icon-tertiary"
                  aria-hidden
                />
                <h3 className="text-title-3-semibold text-text-primary">
                  Select a context policy
                </h3>
                <p className="text-body-2-regular text-text-secondary">
                  Choose a global or workspace policy from the sidebar to inspect and edit its draft, or click{" "}
                  <span className="text-body-2-medium text-text-primary">
                    New Policy
                  </span>{" "}
                  to create one.
                </p>
              </div>
            </div>
          ) : loadingDraft ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-body-regular text-text-tertiary">
              <Spinner size="md" aria-label="Loading policy draft" />
              <span>Loading draft…</span>
            </div>
          ) : draftError || !draft ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div
                role="alert"
                className="flex max-w-lg flex-col gap-3 rounded-3xl border border-border-error-default bg-notification-error-background p-6 text-notification-error-foreground"
              >
                <div className="flex items-center gap-2 text-headline-semibold">
                  <RiErrorWarningLine className="size-5 shrink-0" aria-hidden />
                  <span>Could not load policy draft</span>
                </div>
                <p className="text-body-2-regular">
                  {draftError ?? "Policy draft was not returned by the server."}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="small"
                    leadingIcon={RiRefreshLine}
                    onClick={() => void loadPolicyDraftFor(selectedKey)}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Sticky Draft / Publish Bar */}
              <div className="shrink-0 border-b border-separator-border bg-background-primary-default px-6 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="truncate text-title-3-semibold text-text-primary">
                      {draft.name || draft.id}
                    </h2>
                    <span
                      dir="ltr"
                      className="rounded-md bg-background-secondary-default px-2 py-0.5 font-mono text-caption-1-medium text-text-secondary"
                    >
                      {draft.scope}:{draft.id}
                    </span>
                    <Chip variant="caption" color="yellow" className="rounded-md px-1.5 py-0.5">
                      draft
                    </Chip>
                    {selectedSummary?.latest_version !== null &&
                      selectedSummary?.latest_version !== undefined && (
                        <Chip
                          variant="caption"
                          color="lime"
                          className="rounded-md px-1.5 py-0.5 font-mono"
                        >
                          latest v{selectedSummary.latest_version}
                        </Chip>
                      )}
                    {isPolicyDirty && (
                      <Chip
                        variant="caption"
                        color="orange"
                        className="rounded-md px-1.5 py-0.5"
                      >
                        Unsaved changes
                      </Chip>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isPolicyDirty && (
                      <Button
                        variant="ghost"
                        size="small"
                        leadingIcon={RiArrowGoBackLine}
                        disabled={busyPolicy}
                        onClick={handleRevertDraft}
                      >
                        Revert
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="small"
                      leadingIcon={RiSaveLine}
                      disabled={busyPolicy || !isPolicyDirty}
                      onClick={() => void handleSaveDraft()}
                    >
                      {savingDraft ? "Saving…" : "Save Draft"}
                    </Button>
                    <Button
                      variant="primary"
                      size="small"
                      leadingIcon={RiUploadCloudLine}
                      disabled={busyPolicy}
                      onClick={() => void handlePublish()}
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
                    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-headline-semibold text-text-primary">
                          Policy Details
                        </h3>
                        {draft.updated_at && (
                          <span className="text-caption-1-regular text-text-tertiary">
                            Updated {formatTimestamp(draft.updated_at)}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Input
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
                          <span className="text-caption-1-medium text-text-secondary">
                            Published Versions
                          </span>
                          <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-2lg border border-separator-border bg-background-secondary-default px-2.5 py-1.5">
                            {selectedSummary && selectedSummary.versions.length > 0 ? (
                              selectedSummary.versions.map((ver) => (
                                <Chip
                                  key={ver}
                                  variant="caption"
                                  color="lime"
                                  className="rounded-md px-1.5 py-0.5 font-mono"
                                >
                                  v{ver}
                                </Chip>
                              ))
                            ) : (
                              <span className="text-caption-1-regular text-text-tertiary">
                                No published versions yet (immutable snapshots are created on publish).
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <Textarea
                        label="Description"
                        placeholder="Describe when workflows should attach this context policy…"
                        rows={2}
                        autoResize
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
                    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <h3 className="text-headline-semibold text-text-primary">
                            Soft Exclusions (exclude)
                          </h3>
                          <Chip variant="caption" color="neutral">
                            {draft.exclude.length}
                          </Chip>
                        </div>
                        <p className="text-body-2-regular text-text-secondary">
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
                        chipColor="neutral"
                        disabled={busyPolicy}
                      />
                    </section>

                    {/* Immutable Hard Exclusions */}
                    <section className="flex flex-col gap-4 rounded-3xl border border-border-error-default bg-background-primary-default p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <RiLockLine
                              className="size-4 shrink-0 text-text-error-primary"
                              aria-hidden
                            />
                            <h3 className="text-headline-semibold text-text-primary">
                              Hard Exclusions (hard_exclude)
                            </h3>
                            <Chip
                              variant="caption"
                              color="rose"
                              className="gap-1 rounded-md px-2 py-0.5"
                            >
                              <RiLockLine className="size-3" aria-hidden />
                              <span>Immutable — cannot be overridden by nodes or merge</span>
                            </Chip>
                          </div>
                          <p className="text-body-2-regular text-text-secondary">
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
                        chipColor="rose"
                        disabled={busyPolicy}
                      />
                    </section>

                    {/* Target Access Rules */}
                    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <h3 className="text-headline-semibold text-text-primary">
                              Target Access Rules (targets)
                            </h3>
                            <Chip variant="caption" color="neutral">
                              {buffers.targets.length}
                            </Chip>
                          </div>
                          <p className="text-body-2-regular text-text-secondary">
                            Repository write-scope boundaries enforced by task diff and merge gates.
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="small"
                          leadingIcon={RiAddLine}
                          disabled={busyPolicy}
                          onClick={handleAddTargetRule}
                        >
                          Add Target Rule
                        </Button>
                      </div>

                      {buffers.targets.length === 0 ? (
                        <p className="rounded-xl border border-dashed border-separator-border bg-background-secondary-default px-3.5 py-3 text-body-2-regular text-text-tertiary">
                          No repository target access rules configured.
                        </p>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {buffers.targets.map(({ key, value: rule }, idx) => {
                            const mode: TargetAccessMode = rule.mode ?? "read_only";
                            return (
                              <div
                                key={key}
                                className="flex flex-col gap-4 rounded-2xl border border-separator-border bg-background-secondary-default p-4"
                              >
                                <div className="flex flex-wrap items-end justify-between gap-3">
                                  <Input
                                    label="Repository"
                                    placeholder="backend"
                                    size="small"
                                    inputDir="ltr"
                                    inputClassName="font-mono text-caption-1-regular"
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
                                    <SegmentedControl
                                      aria-label={`Target rule ${idx + 1} access mode`}
                                      selectedKeys={[mode]}
                                      isDisabled={busyPolicy}
                                      onSelectionChange={(keys) => {
                                        const first = Array.from(keys)[0];
                                        if (
                                          first === "read_only" ||
                                          first === "read_write"
                                        ) {
                                          updateTargetRule(key, (prev) => ({
                                            ...prev,
                                            mode: first,
                                          }));
                                        }
                                      }}
                                    >
                                      <SegmentedControlItem id="read_only">
                                        read_only
                                      </SegmentedControlItem>
                                      <SegmentedControlItem id="read_write">
                                        read_write
                                      </SegmentedControlItem>
                                    </SegmentedControl>

                                    <Button
                                      variant="ghost"
                                      size="small"
                                      iconOnly
                                      leadingIcon={RiDeleteBinLine}
                                      aria-label={`Remove target rule ${idx + 1}`}
                                      disabled={busyPolicy}
                                      onClick={() => removeTargetRule(key)}
                                    />
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-caption-1-medium text-text-secondary">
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
                                      chipColor="blue"
                                      disabled={busyPolicy}
                                    />
                                  </div>

                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-caption-1-medium text-text-secondary">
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
                                      chipColor="yellow"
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
                    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <h3 className="text-headline-semibold text-text-primary">
                            Instruction Constraints
                          </h3>
                          <Chip variant="caption" color="neutral">
                            {draft.instruction_constraints.length}
                          </Chip>
                        </div>
                        <p className="text-body-2-regular text-text-secondary">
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
                        chipColor="soft"
                        disabled={busyPolicy}
                      />
                    </section>
                  </div>
                </div>
                <ScrollFade
                  progress={editorFade.progress}
                  surfaceClassName="from-background-full"
                />
              </div>
            </>
          )}
        </main>
      </TabPanel>

      {/* Tab 2: Participants & Roles (actors.yaml) */}
      <TabPanel
        id="actors"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-full"
      >
        {/* Action Bar */}
        <div className="shrink-0 border-b border-separator-border bg-background-primary-default px-6 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-title-3-semibold text-text-primary">
                Participants &amp; Roles (actors.yaml)
              </h2>
              <Chip
                variant="caption"
                color="yellow"
                className="gap-1.5 rounded-md px-2 py-0.5"
              >
                <RiInformationLine className="size-3.5 shrink-0" aria-hidden />
                <span>Local Advisory Roles (v1 — documentary provenance, not RBAC)</span>
              </Chip>
              {isActorsDirty && (
                <Chip
                  variant="caption"
                  color="orange"
                  className="rounded-md px-1.5 py-0.5"
                >
                  Unsaved changes
                </Chip>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isActorsDirty && (
                <Button
                  variant="ghost"
                  size="small"
                  leadingIcon={RiArrowGoBackLine}
                  disabled={savingActors}
                  onClick={handleRevertActors}
                >
                  Revert
                </Button>
              )}
              <Button
                variant="secondary"
                size="small"
                leadingIcon={RiAddLine}
                disabled={loadingActors || savingActors}
                onClick={handleAddActor}
              >
                Add Actor
              </Button>
              <Button
                variant="primary"
                size="small"
                leadingIcon={RiSaveLine}
                disabled={loadingActors || savingActors || !isActorsDirty}
                onClick={() => void handleSaveActors()}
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
              <div className="flex items-start gap-3 rounded-3xl border border-separator-border bg-status-yellow-background p-4 text-status-yellow-text">
                <RiInformationLine
                  className="mt-0.5 size-5 shrink-0"
                  aria-hidden
                />
                <div className="flex flex-col gap-1">
                  <p className="text-body-medium">
                    Local Advisory Roles (v1 — documentary provenance, not RBAC)
                  </p>
                  <p className="text-body-2-regular">
                    In v1 there is no multi-user authentication server. Entries in{" "}
                    <code className="font-mono text-caption-1-medium">actors.yaml</code>{" "}
                    are always saved with enforcement{" "}
                    <code className="font-mono text-caption-1-medium">advisory_local</code>{" "}
                    and record who approved or revised nodes for local audit history.
                  </p>
                </div>
              </div>

              {/* Default Actor Local Preference */}
              <section className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h3 className="text-headline-semibold text-text-primary">
                    Default Actor (this browser)
                  </h3>
                  <p className="text-body-2-regular text-text-secondary">
                    Local UI convenience stored in browser storage for pre-filling governance actions; not written into{" "}
                    <code className="font-mono text-caption-1-medium">actors.yaml</code>.
                  </p>
                </div>

                <Select
                  aria-label="Default actor"
                  placeholder="No default selected"
                  size="sm"
                  selectedKey={defaultActorId ?? "__none__"}
                  isDisabled={loadingActors || plainActors.every((a) => !a.id.trim())}
                  onSelectionChange={(key) => {
                    const str = key == null ? "" : String(key);
                    handleSelectDefaultActor(str === "__none__" ? null : str);
                  }}
                  className="min-w-52"
                >
                  <SelectItem id="__none__">None</SelectItem>
                  {plainActors
                    .filter((a) => a.id.trim().length > 0)
                    .map((a) => (
                      <SelectItem key={a.id} id={a.id}>
                        {a.name.trim() ? `${a.name} (${a.id})` : a.id}
                      </SelectItem>
                    ))}
                </Select>
              </section>

              {/* Actor Directory List */}
              {loadingActors ? (
                <div className="flex items-center justify-center gap-2 rounded-3xl border border-border-button-default bg-background-primary-default py-12 text-body-regular text-text-tertiary">
                  <Spinner size="md" aria-label="Loading actors" />
                  <span>Loading actors.yaml…</span>
                </div>
              ) : actorsError ? (
                <div
                  role="alert"
                  className="flex flex-col gap-3 rounded-3xl border border-border-error-default bg-notification-error-background p-5 text-notification-error-foreground"
                >
                  <p className="text-body-medium">{actorsError}</p>
                  <div>
                    <Button
                      variant="secondary"
                      size="small"
                      leadingIcon={RiRefreshLine}
                      onClick={() => void refreshActors()}
                    >
                      Retry
                    </Button>
                  </div>
                </div>
              ) : actors.length === 0 ? (
                <div className="flex flex-col items-center gap-3 rounded-3xl border border-dashed border-separator-border bg-background-primary-default px-6 py-10 text-center">
                  <RiUserLine
                    className="size-8 text-foreground-icon-tertiary"
                    aria-hidden
                  />
                  <div className="flex flex-col gap-1">
                    <h3 className="text-headline-semibold text-text-primary">
                      No local actors defined
                    </h3>
                    <p className="text-body-2-regular text-text-secondary">
                      Add local human or reviewer profiles with advisory roles for documentary provenance.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="small"
                    leadingIcon={RiAddLine}
                    onClick={handleAddActor}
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
                        className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <RiUserLine
                              className="size-4 shrink-0 text-foreground-icon-secondary"
                              aria-hidden
                            />
                            <span className="truncate text-headline-semibold text-text-primary">
                              {actor.name.trim() || actor.id.trim() || `Actor ${idx + 1}`}
                            </span>
                            {isDefault && (
                              <Chip
                                variant="caption"
                                color="blue"
                                className="rounded-md px-1.5 py-0.5"
                              >
                                Default
                              </Chip>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <Button
                              variant={isDefault ? "secondary" : "ghost"}
                              size="xs"
                              leadingIcon={isDefault ? RiStarFill : RiStarLine}
                              disabled={savingActors || !actor.id.trim()}
                              onClick={() =>
                                handleSelectDefaultActor(isDefault ? null : actor.id)
                              }
                            >
                              {isDefault ? "Default Actor" : "Set Default"}
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              iconOnly
                              leadingIcon={RiDeleteBinLine}
                              aria-label={`Remove actor ${actor.name || actor.id || idx + 1}`}
                              disabled={savingActors}
                              onClick={() => removeActor(key)}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <Input
                            label="Actor ID"
                            placeholder="alice"
                            size="small"
                            inputDir="ltr"
                            inputClassName="font-mono text-caption-1-regular"
                            isRequired
                            isDisabled={savingActors}
                            value={actor.id}
                            onChange={(id) => updateActor(key, { id })}
                          />
                          <Input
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
                          <span className="text-caption-1-medium text-text-secondary">
                            Advisory Roles
                          </span>
                          <StringListEditor
                            ariaLabel={`Actor ${idx + 1} advisory role`}
                            items={actor.roles}
                            onChange={(roles) => updateActor(key, { roles })}
                            placeholder="e.g. tech_lead, reviewer, owner"
                            emptyText="No advisory roles assigned."
                            mono
                            chipColor="yellow"
                            disabled={savingActors}
                          />
                        </div>

                        <Textarea
                          label="Description"
                          placeholder="Optional notes on responsibilities or scope…"
                          rows={2}
                          autoResize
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
            surfaceClassName="from-background-full"
          />
        </div>
      </TabPanel>
    </Tabs>
  );
}
