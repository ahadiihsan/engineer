import { RiAddLine, RiDeleteBinLine } from "@remixicon/react";
import type { TargetAccessMode } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { Segmented } from "@/ds/Segmented";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { StringListEditor } from "./StringListEditor";
import type { PolicyDraftEditor } from "./usePolicyDraft";

/** Which repositories a policy lets nodes write to. */
export function TargetRulesSection({ editor, busyPolicy }: { editor: PolicyDraftEditor; busyPolicy: boolean }) {
  const { buffers, handleAddTargetRule, updateTargetRule, removeTargetRule } = editor;

  return (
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
  );
}
