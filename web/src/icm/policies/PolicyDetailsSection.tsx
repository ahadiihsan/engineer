import type { ContextPolicyDef } from "../types";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import type { PolicyLibrary } from "./usePolicyLibrary";

function formatTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

/** The name and description of a policy, and the versions that were published. */
export function PolicyDetailsSection({ library, draft }: { library: PolicyLibrary; draft: ContextPolicyDef }) {
  const { selectedSummary, busyPolicy, editor } = library;
  const { setDraft } = editor;

  return (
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
  );
}
