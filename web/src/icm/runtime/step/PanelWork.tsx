import { useEffect, useState } from "react";
import { useThemeMode } from "@/src/utils/theme";
import { MarkdownEditor } from "../../../components/MarkdownEditor";
import { RichMarkdown } from "../../../components/RichMarkdown";
import * as icmApi from "../../api";
import { Choice, ErrorNotice } from "../../fields";
import type { InternalTask, InternalTaskStatus } from "../../types";
import { ActionError, ActorFields } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import type { Step } from "./useStep";

function ArtifactEditor({ step, path, exists, editable }: {
  step: Step; path: string; exists: boolean; editable: boolean;
}) {
  const { workspaceId, run, node, query, action } = step;
  const runId = run.id;
  const nodeId = node.id;
  const theme = useThemeMode();
  const [loading, setLoading] = useState(exists);
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [initialExists] = useState(exists);
  const { work_item_id, attempt } = query;

  useEffect(() => {
    if (!initialExists) return;
    let active = true;
    icmApi.getArtifact(workspaceId, runId, nodeId, path, { work_item_id, attempt }).then(
      (text) => { if (active) { setContent(text); setSaved(text); setLoading(false); } },
      (err: unknown) => { if (active) { setError(String(err)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [workspaceId, runId, nodeId, path, initialExists, work_item_id, attempt]);

  if (loading) return <Spinner label="Loading artifact" size="small" />;
  if (error) return <ErrorNotice message={error} />;
  return <>
    <MarkdownEditor label={path} value={content} onChange={setContent} theme={theme}
      disabled={!editable || action.busy} />
    <Button
      variant="secondary"
      size="small"
      className="self-start"
      isDisabled={!editable || action.busy || (exists && saved === content)}
      onPress={async () => {
        if (await step.saveArtifact(path, content)) setSaved(content);
      }}
    >Save Artifact</Button>
  </>;
}

/** The step's checklist with waivers, its conversation, and its documents. */
export function PanelWork({ step }: { step: Step }) {
  const { action, actor, actors, context, execution, node } = step;
  const [humanInput, setHumanInput] = useState("");
  const [artifact, setArtifact] = useState<string | null>(null);
  const [waive, setWaive] = useState<InternalTask | null>(null);
  const [reason, setReason] = useState("");
  const theme = useThemeMode();
  const mutable = ["ready", "blocked", "running", "waiting_human", "awaiting_approval"].includes(execution.status);
  const paths = [...new Set([...node.outputs.map(({ path }) => path), ...context?.artifacts ?? []])];
  const currentPath = artifact ?? paths[0];

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Internal Checklist</h3>
        {!execution.internal_tasks.length && <p className="text-compact font-normal text-ink-soft">No internal tasks.</p>}
        {execution.internal_tasks.map((task) => <div key={task.id} className="flex flex-col gap-2 rounded-card border border-line p-3">
          <div className="flex flex-wrap items-center gap-2 text-label">
            {task.title} {task.required && <Tag tone="outline">Required</Tag>}
          </div>
          <Choice<InternalTaskStatus> label={`Status · ${task.title}`} value={task.status} disabled={!mutable || action.busy}
            options={[
              ["pending", "Pending"], ["in_progress", "In progress"], ["done", "Done"],
              ...(!task.required || task.allow_waiver || task.status === "skipped" ? [["skipped", task.required ? "Waive" : "Skip"]] as const : []),
            ]}
            onChange={(status) => {
              if (status === "skipped" && task.required) {
                if (task.allow_waiver) { setReason(""); setWaive(task); }
              } else void step.updateTask(task.id, status);
            }} />
          {task.status === "skipped" && task.waiver_reason && <p className="text-compact font-normal text-ink-soft">{task.waiver_reason} · {task.waived_by}</p>}
        </div>)}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Collaboration</h3>
        <RichMarkdown content={context?.decisions ?? ""} theme={theme} emptyMessage="No decisions recorded." stripLeadingH1={false} />
        {node.participant.kind === "human_agent" && execution.status === "waiting_human" && <>
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          <TextField label="Human input" size="small" rows={4} value={humanInput} onChange={setHumanInput} />
          <Button
            variant="primary"
            size="small"
            className="self-start"
            isDisabled={action.busy || !step.actorId || !humanInput.trim()}
            onPress={async () => {
              if (await step.reply(humanInput)) setHumanInput("");
            }}
          >Submit Human Input</Button>
        </>}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Output Artifacts</h3>
        {!paths.length && <p className="text-compact font-normal text-ink-soft">No output artifacts defined or recorded.</p>}
        {!!paths.length && <Choice label="Artifact" value={currentPath} options={paths.map((path) => [path, path])}
          onChange={setArtifact} disabled={action.busy} />}
        {currentPath && context && <ArtifactEditor key={currentPath} step={step} path={currentPath} exists={context.artifacts.includes(currentPath)}
          editable={mutable && node.participant.kind !== "agent" && execution.status !== "awaiting_approval"} />}
      </section>
      {waive && <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setWaive(null); }} size="small">
        <DialogHeader title={`Waive ${waive.title}`} />
        <DialogBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          <TextField label="Waiver reason" size="small" rows={3} value={reason} onChange={setReason} />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" isDisabled={action.busy} onPress={() => setWaive(null)}>Cancel</Button>
          <Button
            variant="primary"
            isDisabled={action.busy || !reason.trim() || !step.actorId}
            onPress={async () => {
            if (await step.updateTask(waive.id, "skipped", { waiver_reason: reason.trim(), waived_by: step.actorId })) setWaive(null);
          }}
          >Waive Task</Button>
        </DialogFooter>
      </DialogFrame>}
    </div>
  );
}
