import { useState, type FormEvent } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowRightLine,
  RiCheckLine,
  RiFlowChart,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Textarea } from "@/components/base/textarea/textarea";
import { cx } from "@/utils/cx";
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { Choice, ErrorNotice } from "../fields";
import type { PolicyScope, WorkflowDef } from "../types";

const startingPoints = [
  ["blank", "Blank workflow", "Build your own workflow from an empty canvas."],
  ["builtin_parity", "Built-in Parity", "Start with Engineer’s workflow from intake through delivery."],
  ["product_prd", "Product PRD", "Draft a PRD, run parallel reviews, and collect approval."],
  ["fullstack_parallel", "Full-stack Parallel", "Plan and run parallel frontend and backend work, then verify it."],
] as const;

type StartingPoint = (typeof startingPoints)[number][0];

function fieldSurfaceClass(isInvalid = false) {
  return cx(
    "border shadow-none ring-1",
    isInvalid
      ? "border-border-error-default"
      : "border-border-button-default bg-background-primary-default",
  );
}

function WorkflowDetailsFields({ name, description, onNameChange, onDescriptionChange, autoFocus, bordered }: {
  name: string; description: string;
  onNameChange: (value: string) => void; onDescriptionChange: (value: string) => void;
  autoFocus?: boolean;
  bordered?: boolean;
}) {
  const fieldClassName = bordered
    ? cx(fieldSurfaceClass(), "[&:has(input)]:min-h-11 px-3 py-2.5")
    : undefined;

  return (
    <>
      <Input
        label="Workflow name"
        placeholder="e.g., Incident Triage Flow"
        fieldClassName={fieldClassName}
        value={name}
        onChange={onNameChange}
        autoFocus={autoFocus}
      />
      <Textarea
        label="Description (optional)"
        placeholder="Provide brief context for what this workflow accomplishes..."
        rows={bordered ? 4 : 3}
        fieldClassName={fieldClassName}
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
    <Modal
      isOpen
      size="lg"
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      overlayClassName="items-stretch justify-end p-2 sm:p-4 [&>div:first-child]:bg-black/45"
      className="flex-1 gap-0 rounded-2xl bg-background-primary-default py-0 shadow-lg sm:rounded-3xl"
    >
      <ModalHeader
        title="New workflow"
        description="Configure details and scope before building steps"
        showCloseButton={!busy}
        className="px-6 pt-6 pb-2 sm:px-8 sm:pt-7 [&_h2]:py-0 [&_h2]:text-title-2-semibold [&_p]:mt-1 [&_p]:text-body-regular"
      />

      <ModalBody className="flex flex-col gap-6 px-6 py-5 sm:px-8 sm:py-6">
        <ol aria-label="Creation steps" className="flex items-center gap-3 text-body-medium">
          {(["Details", "Starting point"] as const).map((label, index) => {
            const number = (index + 1) as 1 | 2;
            const isCurrent = step === number;
            const isComplete = step > number;
            const content = (
              <>
                <span
                  className={cx(
                    "grid size-6 shrink-0 place-items-center rounded-full text-caption-1-semibold transition-colors duration-150",
                    isCurrent || isComplete
                      ? "bg-text-primary text-background-primary-default"
                      : "bg-background-tertiary-default text-text-tertiary",
                  )}
                >
                  {isComplete ? <RiCheckLine aria-hidden className="size-3.5" /> : number}
                </span>
                <span className={cx(isCurrent || isComplete ? "text-text-primary" : "text-text-tertiary")}>
                  {label}
                </span>
              </>
            );
            return (
              <li key={label} aria-current={isCurrent ? "step" : undefined} className="flex items-center gap-3">
                {index === 1 && <span aria-hidden className="h-px w-8 bg-separator-border" />}
                {isComplete && !busy ? (
                  <button
                    type="button"
                    onClick={() => { setError(""); setStep(1); }}
                    className="flex cursor-pointer items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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
              bordered
            />

            <div className="grid items-end gap-4 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span id="new-workflow-scope" className="text-body-2-medium text-text-primary">
                  Scope
                </span>
                <SegmentedControl
                  aria-labelledby="new-workflow-scope"
                  className="h-10 items-stretch bg-background-secondary-default"
                  selectedKeys={[scope]}
                  onSelectionChange={(keys) => setScope(keys.has("global") ? "global" : "workspace")}
                >
                  <SegmentedControlItem id="global" className="flex-1">Global</SegmentedControlItem>
                  <SegmentedControlItem id="workspace" className="flex-1" isDisabled={!hasWorkspaces}>Workspace</SegmentedControlItem>
                </SegmentedControl>
              </div>

              {scope === "workspace" ? (
                <Choice
                  label="Workspace"
                  value={selectedWorkspace}
                  options={workspaces.map(({ id }) => [id, id])}
                  onChange={setSelectedWorkspace}
                  triggerClassName="min-h-10 shadow-none"
                />
              ) : (
                <div className="flex min-h-10 items-center">
                  <p className="text-body-2-regular text-text-tertiary">
                    Available in every workspace.
                  </p>
                </div>
              )}
            </div>

            <div className="border-t border-separator-border pt-4">
              <button
                type="button"
                aria-expanded={advancedOpen || idInvalid}
                aria-controls="new-workflow-advanced"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md text-body-2-semibold text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              >
                <RiArrowDownSLine
                  aria-hidden
                  className={cx(
                    "size-4 text-foreground-icon-secondary transition-transform duration-150",
                    !(advancedOpen || idInvalid) && "-rotate-90 rtl:rotate-90",
                  )}
                />
                Advanced
                {!(advancedOpen || idInvalid) && slug && (
                  <code dir="ltr" className="ms-2 rounded bg-background-secondary-default px-1.5 py-0.5 font-mono text-caption-2-regular text-text-tertiary">
                    {slug}
                  </code>
                )}
              </button>

              {(advancedOpen || idInvalid) && (
                <div id="new-workflow-advanced" className="mt-3">
                  <Input
                    label="Workflow ID"
                    value={id}
                    placeholder={defaultId || "incident-triage-flow"}
                    onChange={setId}
                    inputDir="ltr"
                    fieldClassName={cx(fieldSurfaceClass(idInvalid), "min-h-10 px-3")}
                    inputClassName="font-mono text-body-2-regular"
                    isInvalid={idInvalid}
                    errorMessage="Start with a letter or number. Use up to 128 letters, numbers, hyphens, or underscores."
                    hint="Use letters, numbers, hyphens, or underscores."
                  />
                </div>
              )}
            </div>
          </form>
        ) : (
          <section aria-labelledby="workflow-starting-point" className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 id="workflow-starting-point" className="text-headline-semibold text-text-primary">
                Choose a starting point
              </h3>
              <p className="text-body-2-regular text-text-secondary">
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
                      "flex w-full cursor-pointer items-start gap-3.5 rounded-xl border p-4 text-start transition-[border-color,background-color] duration-150 ease",
                      "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                      "disabled:cursor-not-allowed disabled:opacity-60",
                      selected
                        ? "border-text-primary bg-background-secondary-default"
                        : "border-separator-border bg-background-primary-default hover:border-border-button-hover hover:bg-background-secondary-default/50",
                    )}
                  >
                    <span
                      className={cx(
                        "grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-150",
                        selected
                          ? "bg-text-primary text-background-primary-default"
                          : "bg-background-secondary-default text-foreground-icon-secondary",
                      )}
                    >
                      <Icon aria-hidden className="size-4.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-body-semibold text-text-primary">{title}</span>
                      <span className="text-body-2-regular text-text-secondary">{explanation}</span>
                    </span>
                    <span
                      aria-hidden
                      className={cx(
                        "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border transition-colors duration-150",
                        selected
                          ? "border-text-primary bg-text-primary text-background-primary-default"
                          : "border-border-button-default bg-background-primary-default",
                      )}
                    >
                      {selected && <RiCheckLine className="size-3.5" />}
                    </span>
                  </button>
                );
              })}
            </div>

            {!isBlank && (
              <p className="rounded-xl bg-background-secondary-default px-3.5 py-2.5 text-caption-1-regular text-text-secondary">
                Template installation publishes version 1 and installs any required global context policies.
              </p>
            )}
          </section>
        )}
      </ModalBody>

      <ModalFooter className="mt-0 flex-row items-center justify-between border-t border-separator-border px-6 py-4 sm:px-8 sm:py-5">
        <span className="text-body-2-regular text-text-tertiary tabular-nums">
          Step {step} of 2
        </span>
        <div className="flex items-center gap-2">
          {step === 1 ? (
            <>
              <Button variant="secondary" onClick={onClose}>Cancel</Button>
              <Button type="submit" form="new-workflow-form" trailingIcon={RiArrowRightLine} disabled={!canContinue}>
                Continue
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" leadingIcon={RiArrowLeftLine} disabled={busy} onClick={() => { setError(""); setStep(1); }}>
                Back
              </Button>
              <Button disabled={busy} onClick={() => void create()}>
                {busy ? "Creating…" : "Create workflow"}
              </Button>
            </>
          )}
        </div>
      </ModalFooter>
    </Modal>
  );
}

export function EditWorkflowDetailsDialog({ draft, onClose, onApply }: {
  draft: WorkflowDef; onClose: () => void; onApply: (details: Pick<WorkflowDef, "name" | "description">) => void;
}) {
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open) onClose(); }}>
      <ModalHeader title="Edit workflow details" description="Changes are saved with your workflow draft." />
      <ModalBody className="flex flex-col gap-4">
        <WorkflowDetailsFields
          name={name}
          description={description}
          onNameChange={setName}
          onDescriptionChange={setDescription}
          autoFocus
          bordered
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button
          disabled={!name.trim() || (name.trim() === draft.name && description.trim() === draft.description)}
          onClick={() => onApply({ name: name.trim(), description: description.trim() })}
        >
          Apply changes
        </Button>
      </ModalFooter>
    </Modal>
  );
}
