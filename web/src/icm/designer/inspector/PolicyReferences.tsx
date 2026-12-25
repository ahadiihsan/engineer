import { useMemo } from "react";
import { RiCloseLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { Choice, InfoTip, readable } from "../../fields";
import type { PolicyRef, PolicySummary } from "../../types";
import { PolicyPicker } from "./PolicyPicker";
import { usePolicyPicker } from "./usePolicyPicker";

function AttachedPolicy({ policyRef, policy, onChange, onRemove }: {
  policyRef: PolicyRef;
  /** Missing when it is no longer published. */
  policy?: PolicySummary;
  onChange: (next: PolicyRef) => void;
  onRemove: () => void;
}) {
  const displayName = policy?.name ?? policyRef.id;
  const versionSet = new Set(policy?.versions ?? []);
  if (policyRef.version != null) versionSet.add(policyRef.version);
  const sortedVersions = [...versionSet].sort((a, b) => b - a);
  const latestVersion = policy?.latest_version ?? sortedVersions[0] ?? null;
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line bg-ground/40 px-3 py-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-compact text-ink">{displayName}</span>
            <Tag
              tone="outline"
              className="rounded-full px-1.5 py-0"
            >
              {readable(policyRef.scope)}
            </Tag>
            {!policy && (
              <Tag tone="strong" className="rounded-full px-1.5 py-0">
                Unavailable
              </Tag>
            )}
          </div>
          {!policy && (
            <p className="mt-0.5 text-micro font-normal text-ink">
              No longer published or accessible. Remove it or re-publish the policy.
            </p>
          )}
        </div>
        <IconButton
          icon={RiCloseLine}
          size="tiny"
          label={`Remove ${displayName}`}
          onPress={onRemove}
        />
      </div>
      <Choice
        label="Version"
        tip="Latest at run start picks the newest published version when a run begins. Pin a version for reproducible runs."
        value={policyRef.version == null ? "latest" : String(policyRef.version)}
        options={[
          ["latest", latestVersion != null ? `Latest at run start (v${latestVersion})` : "Latest at run start"],
          ...sortedVersions.map((version): [string, string] => [String(version), `v${version}`]),
        ]}
        onChange={(version) => onChange({ ...policyRef, version: version === "latest" ? null : Number(version) })}
      />
    </div>
  );
}

export function PolicyReferences({ policies, refs, onChange }: {
  policies: PolicySummary[]; refs: PolicyRef[]; onChange: (refs: PolicyRef[]) => void;
}) {
  const picker = usePolicyPicker(policies);
  const { available } = picker;

  const policyMap = useMemo(() => {
    const map = new Map<string, PolicySummary>();
    for (const policy of available) {
      map.set(`${policy.scope}:${policy.id}`, policy);
    }
    return map;
  }, [available]);

  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="flex items-center gap-1.5">
          <h4 className="text-compact text-ink">Context policies</h4>
          {refs.length > 0 && (
            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-ground px-1.5 text-micro font-semibold text-ink-soft tabular-nums">
              {refs.length}
            </span>
          )}
          <InfoTip
            label="About Context policies"
            text="Reusable bundles of mounts, references, excludes, hard-excludes, target rules, and instruction constraints. When attached, they merge automatically with this step's own settings below (Mount wins over Reference for the same path; policy hard-excludes cannot be overridden)."
          />
        </div>
        <p className="mt-0.5 text-caption font-normal text-ink-soft">
          Reusable bundles merged with this step’s local mounts, references, excludes, target rules, and constraints.
        </p>
      </div>

      {refs.length === 0 && available.length > 0 && (
        <p className="text-caption font-normal text-ink-soft">
          No policies attached. This step uses only its local context rules below.
        </p>
      )}

      {refs.length > 0 && (
        <div className="flex flex-col gap-2">
          {refs.map((ref) => {
            const key = `${ref.scope}:${ref.id}`;
            return (
              <AttachedPolicy
                key={key}
                policyRef={ref}
                policy={policyMap.get(key)}
                onChange={(next) => onChange(refs.map((entry) => (`${entry.scope}:${entry.id}` === key ? next : entry)))}
                onRemove={() => onChange(refs.filter((entry) => `${entry.scope}:${entry.id}` !== key))}
              />
            );
          })}
        </div>
      )}

      {available.length === 0 ? (
        <p className="rounded-card border border-dashed border-line px-3 py-2.5 text-caption font-normal text-ink-soft">
          No published context policies yet.
        </p>
      ) : (
        <PolicyPicker picker={picker} refs={refs} onChange={onChange} />
      )}
    </div>
  );
}
