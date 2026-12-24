import { useState, type FormEvent } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowRightLine,
  RiCheckLine,
  RiCloseLine,
  RiFlowChart,
} from "@remixicon/react";
import { Heading } from "react-aria-components";
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { PolicyScope, WorkflowDef } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Segmented } from "@/ds/Segmented";
import { Select } from "@/ds/Select";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

const startingPoints = [
  ["blank", "Blank workflow", "Build your own workflow from an empty canvas."],
  ["builtin_parity", "Built-in Parity", "Start with Engineer’s workflow from intake through delivery."],
  ["product_prd", "Product PRD", "Draft a PRD, run parallel reviews, and collect approval."],
  ["fullstack_parallel", "Full-stack Parallel", "Plan and run parallel frontend and backend work, then verify it."],
] as const;

type StartingPoint = (typeof startingPoints)[number][0];

const DESCRIPTION_ROWS = 4;

function WorkflowDetailsFields({ name, description, onNameChange, onDescriptionChange, autoFocus }: {
  name: string; description: string;
  onNameChange: (value: string) => void; onDescriptionChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <>
      <TextField
        label="Workflow name"
        placeholder="e.g., Incident Triage Flow"
        value={name}
        onChange={onNameChange}
        autoFocus={autoFocus}
      />
      <TextField
        label="Description (optional)"
        placeholder="Provide brief context for what this workflow accomplishes..."
        rows={DESCRIPTION_ROWS}
        value={description}
        onChange={onDescriptionChange}
      />
    </>
  );
}

export function NewWorkflowDialog({ workspaces, defaultWorkspaceId, onClose, onCreate }: {
  workspaces: WorkspaceSummary[]; defaultWorkspaceId: string;
  onClose: () => void; onCreate: (workspaceId: string, workflow: WorkflowDef) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const hasWorkspaces = workspaces.length > 0;
  const currentWorkspace = defaultWorkspaceId || workspaces[0]?.id || "";
  const [selectedWorkspace, setSelectedWorkspace] = useState(currentWorkspace);
  const [scope, setScope] = useState<PolicyScope>("global");
  const requestWorkspace = scope === "global" ? (currentWorkspace || "__global__") : selectedWorkspace;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [id, setId] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [startingPoint, setStartingPoint] = useState<StartingPoint>("blank");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const defaultId = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 128).replace(/^-+|-+$/g, "");
  const slug = id.trim() || defaultId;
  const validSlug = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(slug);
  const idInvalid = (!!id || !!name.trim()) && !validSlug;
  const canContinue = !!name.trim() && !!requestWorkspace && validSlug;
  const isBlank = startingPoint === "blank";

  function handleContinue(event?: FormEvent) {
    event?.preventDefault();
    if (!canContinue) {
      if (idInvalid) setAdvancedOpen(true);
      return;
    }
    setError("");
    setStep(2);
  }

  async function create() {
    if (busy || !canContinue) return;
    setBusy(true);
    setError("");
    try {
      const existing = await icmApi.listWorkflows(requestWorkspace);
      if (existing.some((workflow) => workflow.scope === scope && workflow.id === slug)) {
        setStep(1);
        setAdvancedOpen(true);
        setError("A workflow with this ID already exists. Change the name or choose a different ID in Advanced.");
        return;
      }
      const details = { name: name.trim(), description: description.trim(), scope };
      const workflow = isBlank
        ? await icmApi.createWorkflow({
          workspace: requestWorkspace,
          workflow: { id: slug, ...details, version: 0, nodes: [], edges: [] },
        })
        : (await icmApi.installWorkflowFromTemplate({
          workspace: requestWorkspace,
          template_id: startingPoint,
          workflow_id: slug,
          ...details,
        })).workflow;
      onCreate(requestWorkspace, workflow);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogFrame
      isOpen
      size="medium"
      placement="end"
      isBusy={busy}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      className="max-w-160"
    >
      <div className="flex shrink-0 items-start gap-3 pt-6 pb-2 ps-6 pe-4 sm:pt-7 sm:ps-8 sm:pe-6">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Heading slot="title" className="text-title text-balance text-ink">New workflow</Heading>
          <p className="text-body text-pretty text-ink-soft">Configure details and scope before building steps</p>
        </div>
        <IconButton icon={RiCloseLine} label="Close" size="small" isDisabled={busy} onPress={onClose} />
      </div>

      <DialogBody className="flex flex-col gap-6 px-6 py-5 sm:px-8 sm:py-6">
        <ol aria-label="Creation steps" className="flex items-center gap-3 text-label">
          {(["Details", "Starting point"] as const).map((label, index) => {
            const number = (index + 1) as 1 | 2;
            const isCurrent = step === number;
            const isComplete = step > number;
            const content = (
              <>
                <span
                  className={cx(
                    "grid size-6 shrink-0 place-items-center rounded-full text-caption font-semibold transition-colors duration-150",
                    isCurrent || isComplete
                      ? "bg-ink text-surface"
                      : "bg-ink/6 text-ink-soft",
                  )}
                >
                  {isComplete ? <RiCheckLine aria-hidden className="size-3.5" /> : number}
                </span>
                <span className={cx(isCurrent || isComplete ? "text-ink" : "text-ink-soft")}>
                  {label}
                </span>
              </>
            );
            return (
              <li key={label} aria-current={isCurrent ? "step" : undefined} className="flex items-center gap-3">
                {index === 1 && <span aria-hidden className="h-px w-8 bg-line" />}
                {isComplete && !busy ? (
                  <button
                    type="button"
                    onClick={() => { setError(""); setStep(1); }}
                    className="flex cursor-pointer items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ink"
                  >
                    {content}
                  </button>
                ) : (
                  <span className="flex items-center gap-2">{content}</span>
                )}
              </li>
            );
          })}
        </ol>

        {error && <ErrorNotice message={error} />}

        {step === 1 ? (
          <form id="new-workflow-form" onSubmit={handleContinue} className="flex flex-col gap-5">
            <WorkflowDetailsFields
              name={name}
              description={description}
              onNameChange={setName}
              onDescriptionChange={setDescription}
              autoFocus
            />

            <div className="grid items-end gap-4 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span aria-hidden className="text-label text-ink">
                  Scope
                </span>
                <Segmented<PolicyScope>
                  label="Scope"
                  isWide
                  options={[
                    { id: "global", label: "Global" },
                    { id: "workspace", label: "Workspace", isDisabled: !hasWorkspaces },
                  ]}
                  value={scope}
                  onChange={setScope}
                />
              </div>

              {scope === "workspace" ? (
                <Select
                  label="Workspace"
                  value={selectedWorkspace || null}
                  options={workspaces.map(({ id }) => ({ id, label: id }))}
                  onChange={setSelectedWorkspace}
                />
              ) : (
                <div className="flex min-h-10 items-center">
                  <p className="text-compact font-normal text-ink-soft">
                    Available in every workspace.
                  </p>
                </div>
              )}
            </div>

            <div className="border-t border-line pt-4">
              <button
                type="button"
                aria-expanded={advancedOpen || idInvalid}
                aria-controls="new-workflow-advanced"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md text-compact font-semibold text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
              >
                <RiArrowDownSLine
                  aria-hidden
                  className={cx(
                    "size-4 text-ink-soft transition-transform duration-150",
                    !(advancedOpen || idInvalid) && "-rotate-90 rtl:rotate-90",
                  )}
                />
                Advanced
                {!(advancedOpen || idInvalid) && slug && (
                  <code dir="ltr" className="ms-2 rounded bg-ground px-1.5 py-0.5 font-mono text-micro font-normal text-ink-soft">
                    {slug}
                  </code>
                )}
              </button>

              {(advancedOpen || idInvalid) && (
                <div id="new-workflow-advanced" className="mt-3">
                  <TextField
                    label="Workflow ID"
                    value={id}
                    placeholder={defaultId || "incident-triage-flow"}
                    onChange={setId}
                    isMono
                    inputClassName="[direction:ltr]"
                    error={idInvalid ? "Start with a letter or number. Use up to 128 letters, numbers, hyphens, or underscores." : undefined}
                    hint="Use letters, numbers, hyphens, or underscores."
                  />
                </div>
              )}
            </div>
          </form>
        ) : (
          <section aria-labelledby="workflow-starting-point" className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 id="workflow-starting-point" className="text-heading text-ink">
                Choose a starting point
              </h3>
              <p className="text-compact font-normal text-ink-soft">
                Start with an empty canvas or install a prebuilt template.
              </p>
            </div>

            <div role="radiogroup" aria-labelledby="workflow-starting-point" className="mt-1 flex flex-col gap-2.5">
              {startingPoints.map(([value, title, explanation]) => {
                const selected = startingPoint === value;
                const Icon = value === "blank" ? RiAddLine : RiFlowChart;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={busy}
                    onClick={() => setStartingPoint(value)}
                    className={cx(
                      "flex w-full cursor-pointer items-start gap-3.5 rounded-card border p-4 text-start transition-[border-color,background-color] duration-150 ease",
                      "outline-none focus-visible:ring-2 focus-visible:ring-ink",
                      "disabled:cursor-not-allowed disabled:opacity-60",
                      selected
                        ? "border-ink bg-ground"
                        : "border-line bg-surface hover:border-ink/35 hover:bg-ground/50",
                    )}
                  >
                    <span
                      className={cx(
                        "grid size-9 shrink-0 place-items-center rounded-control transition-colors duration-150",
                        selected
                          ? "bg-ink text-surface"
                          : "bg-ground text-ink-soft",
                      )}
                    >
                      <Icon aria-hidden className="size-4.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-label font-semibold text-ink">{title}</span>
                      <span className="text-compact font-normal text-ink-soft">{explanation}</span>
                    </span>
                    <span
                      aria-hidden
                      className={cx(
                        "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border transition-colors duration-150",
                        selected
                          ? "border-ink bg-ink text-surface"
                          : "border-line-strong bg-surface",
                      )}
                    >
                      {selected && <RiCheckLine className="size-3.5" />}
                    </span>
                  </button>
                );
              })}
            </div>

            {!isBlank && (
              <p className="rounded-card bg-ground px-3.5 py-2.5 text-caption font-normal text-ink-soft">
                Template installation publishes version 1 and installs any required global context policies.
              </p>
            )}
          </section>
        )}
      </DialogBody>

      <DialogFooter className="justify-between px-6 sm:px-8">
        <span className="text-compact font-normal text-ink-soft tabular-nums">
          Step {step} of 2
        </span>
        <div className="flex items-center gap-2">
          {step === 1 ? (
            <>
              <Button variant="secondary" onPress={onClose}>Cancel</Button>
              <Button variant="primary" type="submit" form="new-workflow-form" trailingIcon={RiArrowRightLine} isDisabled={!canContinue}>
                Continue
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" icon={RiArrowLeftLine} isDisabled={busy} onPress={() => { setError(""); setStep(1); }}>
                Back
              </Button>
              <Button variant="primary" isDisabled={busy} onPress={() => void create()}>
                {busy ? "Creating…" : "Create workflow"}
              </Button>
            </>
          )}
        </div>
      </DialogFooter>
    </DialogFrame>
  );
}

export function EditWorkflowDetailsDialog({ draft, onClose, onApply }: {
  draft: WorkflowDef; onClose: () => void; onApply: (details: Pick<WorkflowDef, "name" | "description">) => void;
}) {
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);

  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="small">
      <DialogHeader title="Edit workflow details" description="Changes are saved with your workflow draft." />
      <DialogBody className="flex flex-col gap-4">
        <WorkflowDetailsFields
          name={name}
          description={description}
          onNameChange={setName}
          onDescriptionChange={setDescription}
          autoFocus
        />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={!name.trim() || (name.trim() === draft.name && description.trim() === draft.description)}
          onPress={() => onApply({ name: name.trim(), description: description.trim() })}
        >
          Apply changes
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
