import { TextField } from "@/ds/TextField";
import { Choice, InfoTip, Lines, Rows } from "../../fields";
import type { TargetAccessRule, WorkspaceCatalogDto } from "../../types";

/** Which repositories a step may read or change, and where in them. */
export function TargetRules({ targets, catalog, onChange }: {
  targets: TargetAccessRule[];
  catalog?: WorkspaceCatalogDto | null;
  onChange: (targets: TargetAccessRule[]) => void;
}) {
  const repoOptions: Array<[string, string]> = [
    ["*", "All workspace repositories (*)"],
    ...(catalog?.targets ?? []).map((t): [string, string] => [t.name, `${t.name} (${t.base_branch})`]),
  ];

  return (
    <Rows<TargetAccessRule>
      label="Target rules"
      addLabel="Add target rule"
      itemLabel={(target, index) => target.repo.trim() || `Target rule #${index + 1}`}
      labelExtra={
        <InfoTip
          label="About Target rules"
          text="Sets per-repository access (read-only or read/write) and allowed or excluded file paths for this step. Composed with attached context policies."
        />
      }
      description="Repository read/write access and path boundaries for this step."
      items={targets}
      onChange={onChange}
      create={() => ({ repo: "", mode: "read_only", allowed_paths: [], excluded_paths: [] })}
    >
      {(target, update) => (
        <>
          {repoOptions.length > 1 ? (
            <Choice
              label="Target repository"
              value={repoOptions.some(([k]) => k === target.repo) ? target.repo : null}
              options={repoOptions}
              placeholder={target.repo || "Select repository"}
              onChange={(repo) => update({ ...target, repo })}
            />
          ) : (
            <TextField
              label="Target repository"
              size="small"
              value={target.repo}
              onChange={(repo) => update({ ...target, repo })}
            />
          )}
          <Choice<TargetAccessRule["mode"]>
            label="Access mode"
            tip="Read only always wins if another matching rule is read-only. Cognitive profile clamps all targets to read-only."
            value={target.mode}
            options={[
              ["read_only", "Read only", "Inspect files only; always wins over read/write across matching rules."],
              ["read_write", "Read and write", "Permit edits in this repo (clamped to read-only under Cognitive profile)."],
            ]}
            onChange={(mode) => update({ ...target, mode })}
          />
          <Lines label="Allowed paths" value={target.allowed_paths} onChange={(allowed_paths) => update({ ...target, allowed_paths })} />
          <Lines label="Excluded paths" value={target.excluded_paths} onChange={(excluded_paths) => update({ ...target, excluded_paths })} />
        </>
      )}
    </Rows>
  );
}
