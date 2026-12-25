import { RiAddLine, RiDeleteBinLine } from "@remixicon/react";
import type { ContextSource, ResourceResolutionMode } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { Segmented } from "@/ds/Segmented";
import { Select } from "@/ds/Select";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { convertSourceKind, EDITABLE_SOURCE_KINDS, SOURCE_KIND_LABELS, type SourceKind } from "./contextSources";
import { makeClientKey, type KeyedItem } from "./shared";

export function SourceListEditor({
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
