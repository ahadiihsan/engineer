import { RiLockLine } from "@remixicon/react";
import type { ContextPolicyDef } from "../types";
import { ScrollFade } from "@/ds/ScrollFade";
import { Tag } from "@/ds/Tag";
import { PolicyDetailsSection } from "./PolicyDetailsSection";
import { PolicyEditorBar } from "./PolicyEditorBar";
import { SourceListEditor } from "./SourceListEditor";
import { StringListEditor } from "./StringListEditor";
import { TargetRulesSection } from "./TargetRulesSection";
import type { PolicyLibrary } from "./usePolicyLibrary";

/** The draft of the selected policy, section by section. */
export function PolicyEditor({ library, draft }: { library: PolicyLibrary; draft: ContextPolicyDef }) {
  const { busyPolicy, editor, editorFade } = library;
  const { buffers, setBuffers, setDraft } = editor;

  return (
    <>
      {/* Sticky Draft / Publish Bar */}
      <PolicyEditorBar library={library} draft={draft} />

      {/* Scrollable Editor Content */}
      <div className="relative min-h-0 flex-1">
        <div
          onScroll={editorFade.onScroll}
          className="h-full overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto flex max-w-4xl flex-col gap-5 pb-8">
            {/* Metadata */}
            <PolicyDetailsSection library={library} draft={draft} />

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
            <TargetRulesSection editor={editor} busyPolicy={busyPolicy} />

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
  );
}
