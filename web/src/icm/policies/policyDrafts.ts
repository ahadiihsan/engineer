import type { ContextPolicyDef, ContextSource, PolicyScope, TargetAccessRule } from "../types";
import { normalizeSource } from "./contextSources";
import { makeClientKey, type KeyedItem } from "./shared";

export interface PolicyKey {
  scope: PolicyScope;
  id: string;
}

export function policyCompositeKey(scope: PolicyScope, id: string): string {
  return `${scope}:${id}`;
}

export function normalizePolicy(policy: ContextPolicyDef): ContextPolicyDef {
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

/** What counts as an edit: everything but the version and the time of the last change. */
export function policyComparableJson(policy: ContextPolicyDef): string {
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

/** The lists of a draft whose rows need a key while they are edited. */
export interface PolicyEditorBuffers {
  mount: KeyedItem<ContextSource>[];
  reference: KeyedItem<ContextSource>[];
  targets: KeyedItem<TargetAccessRule>[];
}

export function buildBuffers(policy: ContextPolicyDef): PolicyEditorBuffers {
  return {
    mount: policy.mount.map((value) => ({ key: makeClientKey("mnt"), value })),
    reference: policy.reference.map((value) => ({ key: makeClientKey("ref"), value })),
    targets: policy.targets.map((value) => ({ key: makeClientKey("tgt"), value })),
  };
}

export function buildPolicyFromDraft(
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
