import { useState } from "react";
import * as icmApi from "../../api";
import { BoundaryBadge, ContextBoundaries, ContextRules } from "../../designer/ContextPreviewModal";
import { readable } from "../../fields";
import type { NodeContextResponse, ReferenceFileResponse } from "../../types";
import { ActionError } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/ds/Table";
import { Tag } from "@/ds/Tag";
import type { Step } from "./useStep";

export function DriftWarning({ drift, blocked, onRefresh, busy }: {
  drift: string[]; blocked: boolean; onRefresh: () => void; busy: boolean;
}) {
  if (!drift.length) return null;
  return <section role="status" className="flex flex-col gap-2 rounded-card bg-ink/6 p-3 text-compact font-normal text-ink">
    <h3 className="text-label">Context drift</h3>
    <ul className="list-disc ps-5">{drift.map((entry) => <li key={entry} className="break-all">{entry}</li>)}</ul>
    {blocked && <p>This attempt blocks reads of drifted files. Restore the pinned file content, then check again.</p>}
    <Button variant="secondary" size="tiny" className="self-start" isDisabled={busy} onPress={onRefresh}>Check Context Again</Button>
  </section>;
}

/** What this attempt was given to work with, and by which rules. */
export function PanelContext({ step, context }: { step: Step; context: NodeContextResponse }) {
  const [reference, setReference] = useState<ReferenceFileResponse | null>(null);
  const [readError, setReadError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const { workspaceId, run, node, execution, query, action } = step;
  const onRefresh = () => void action.reload();
  const canRead = Boolean(execution.started_at) || execution.status === "blocked";

  async function readReference(path: string) {
    setReadError(null);
    setReading(true);
    try {
      setReference(await icmApi.getReferenceFile(workspaceId, run.id, node.id, path, query));
    } catch (err) {
      setReadError(err);
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <DriftWarning drift={context.context_drift} blocked={context.context_snapshot.drift_policy === "block_until_refreshed"}
        busy={action.busy} onRefresh={onRefresh} />
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Input Artifacts</h3>
        {context.input_statuses.length ? (
          <Table label="Input resolution">
            <TableHeader>
              <TableColumn isRowHeader>Artifact</TableColumn>
              <TableColumn>Status</TableColumn>
              <TableColumn>Producer attempt</TableColumn>
            </TableHeader>
            <TableBody items={context.input_statuses.map((input, index) => ({ ...input, id: index }))}>
              {(input) => <TableRow id={input.id}>
                <TableCell><div className="break-all">{input.node_id} / {input.path}</div><p className="text-ink-soft">{input.message}</p></TableCell>
                <TableCell><Tag tone={input.status === "resolved" ? "soft" : input.required ? "strong" : "outline"}>{readable(input.status)}</Tag></TableCell>
                <TableCell>{input.producer_attempt == null ? "—" : `${input.producer_attempt} · Epoch ${input.producer_epoch ?? "—"}`}</TableCell>
              </TableRow>}
            </TableBody>
          </Table>
        ) : <p className="text-compact font-normal text-ink-soft">No input artifacts reported.</p>}
      </section>
      {context.instructions && <section className="flex flex-col gap-2">
        <h3 className="text-heading">Instructions</h3>
        <p className="whitespace-pre-wrap text-compact font-normal">{context.instructions}</p>
      </section>}
      {!!context.instruction_constraints.length && <section className="flex flex-col gap-2">
        <h3 className="text-heading">Instruction Constraints</h3>
        <ul className="list-disc ps-5 text-compact font-normal">
          {context.instruction_constraints.map((text, index) => <li key={index}>{text}</li>)}
        </ul>
      </section>}
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Mounted Files</h3>
        {!context.context_snapshot.mounted_files.length && <p className="text-compact font-normal text-ink-soft">None resolved</p>}
        {context.context_snapshot.mounted_files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2 text-compact font-normal">
          <span className="break-all">{file.logical_source}</span> <BoundaryBadge level={file.enforcement} />
        </div>)}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Reference Files</h3>
        {!context.context_snapshot.reference_files.length && <p className="text-compact font-normal text-ink-soft">None resolved</p>}
        {context.context_snapshot.reference_files.length > 0 && !canRead && (
          <p className="text-compact font-normal text-ink-soft">Start the node to pin its reference files for this attempt.</p>
        )}
        <ActionError error={readError} busy={action.busy} refresh={() => {
          setReadError(null);
          onRefresh();
        }} />
        {context.context_snapshot.reference_files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="small"
            isDisabled={!canRead || reading}
            onPress={() => void readReference(file.logical_source)}
            className="h-auto break-all whitespace-normal text-start"
          >
            Read {file.logical_source}
          </Button>
          <BoundaryBadge level={file.enforcement} />
        </div>)}
      </section>
      <ContextRules snapshot={context.context_snapshot} />
      <section className="flex flex-col gap-2">
        <h3 className="text-heading">Context Boundaries</h3>
        <ContextBoundaries boundaries={context.enforcement} />
      </section>
      {reference && <DialogFrame isOpen onOpenChange={(open) => { if (!open) setReference(null); }} size="large">
        <DialogHeader title={reference.path} description={reference.drifted ? "This file changed after the context was resolved." : reference.resolved_path} />
        <DialogBody><pre className="whitespace-pre-wrap break-all font-mono text-caption font-normal">{reference.content}</pre></DialogBody>
        <DialogFooter><Button variant="secondary" onPress={() => setReference(null)}>Close</Button></DialogFooter>
      </DialogFrame>}
    </div>
  );
}
