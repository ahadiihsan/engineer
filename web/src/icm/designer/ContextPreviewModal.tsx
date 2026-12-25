import { useEffect, useState } from "react";
import * as icmApi from "../api";
import { Choice, ErrorNotice, readable } from "../fields";
import type { ContextSnapshot, EnforcementBoundaryLevel, EnforcementBoundarySummary, IcmWorkItem, NodeDef, PolicyPreviewResponse, ResolvedFile } from "../types";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";

export function BoundaryBadge({ level }: { level: EnforcementBoundaryLevel }) {
  return (
    <Tag tone={level === "enforced" ? "soft" : "strong"}>
      {level === "advisory_local" ? "AdvisoryLocal" : readable(level)}
    </Tag>
  );
}

export function ContextBoundaries({ boundaries }: { boundaries: EnforcementBoundarySummary[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {boundaries.map((boundary) => <li key={boundary.boundary} className="flex flex-col items-start gap-1">
        <div className="flex flex-wrap items-center gap-2 text-label">
          {readable(boundary.boundary)} <BoundaryBadge level={boundary.level} />
        </div>
        <p className="text-compact font-normal text-ink-soft">{boundary.description}</p>
      </li>)}
    </ul>
  );
}

function FileList({ title, files }: { title: string; files: ResolvedFile[] }) {
  return <section className="flex flex-col gap-1">
    <h3 className="text-heading">{title}</h3>
    {!files.length && <p className="text-compact font-normal text-ink-soft">None resolved</p>}
    {files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2 text-compact font-normal">
      <span className="break-all">{file.logical_source}</span>
      <BoundaryBadge level={file.enforcement} />
      <span className="break-all text-ink-soft">{file.resolved_path}</span>
    </div>)}
  </section>;
}

export function ContextRules({ snapshot }: { snapshot: ContextSnapshot }) {
  return <>
    <section className="flex flex-col gap-2">
      <h3 className="text-heading">Excluded Patterns</h3>
      <div className="break-all text-compact font-normal">Excluded: {snapshot.excluded_paths.join(", ") || "None"}</div>
      <div className="break-all text-compact font-normal">Hard-excluded: {snapshot.hard_excluded_paths.join(", ") || "None"}</div>
    </section>
    <section className="flex flex-col gap-2">
      <h3 className="text-heading">Repository Targets</h3>
      {!snapshot.targets.length && <p className="text-compact font-normal text-ink-soft">No targets resolved</p>}
      {snapshot.targets.map((target) => <div key={target.repo} className="flex flex-col gap-1 rounded-card border border-line p-3 text-compact font-normal">
        <div className="flex flex-wrap items-center gap-2 text-label">
          {target.repo} · {readable(target.mode)} <BoundaryBadge level={target.enforcement} />
        </div>
        <p className="break-all">Allowed: {target.allowed_paths.join(", ") || "Entire repository"}</p>
        <p className="break-all">Excluded: {target.excluded_paths.join(", ") || "None"}</p>
        {target.clamped_by_profile && <p className="text-ink-soft">Access limited by execution profile.</p>}
      </div>)}
    </section>
  </>;
}

export function ContextPreviewModal({ workspaceId, node, onClose }: {
  workspaceId: string; node: NodeDef; onClose: () => void;
}) {
  const [items, setItems] = useState<IcmWorkItem[]>([]);
  const [itemKey, setItemKey] = useState("sample");
  const [preview, setPreview] = useState<PolicyPreviewResponse | null>(null);
  const [error, setError] = useState("");
  const [itemError, setItemError] = useState("");
  const selected = items.find((item) => `item:${item.id}` === itemKey);

  useEffect(() => {
    let active = true;
    icmApi.listWorkItems(workspaceId).then(
      (result) => { if (active) setItems(result); },
      (err: unknown) => { if (active) setItemError(String(err)); },
    );
    return () => { active = false; };
  }, [workspaceId]);

  useEffect(() => {
    let active = true;
    setPreview(null);
    setError("");
    icmApi.previewPolicy({
      workspace: workspaceId,
      node,
      work_item_id: selected?.id,
      run_id: selected?.active_run_id,
      session_isolation: node.context.fresh_session ? "enforced" : "advisory",
    }).then(
      (result) => { if (active) setPreview(result); },
      (err: unknown) => { if (active) setError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { active = false; };
  }, [workspaceId, node, selected]);

  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="large">
      <DialogHeader
        title={`Context Preview · ${node.name}`}
        description="Non-binding dry run. Context is resolved again for each real node attempt."
      />
      <DialogBody className="flex flex-col gap-4">
        <Choice label="Preview with work item" value={itemKey} onChange={setItemKey}
          options={[["sample", "No work item"], ...items.map((item): [string, string] => [`item:${item.id}`, item.title])]} />
        {itemError && <ErrorNotice message={itemError} />}
        {error && <ErrorNotice message={error} />}
        {!preview && !error && <Spinner size="medium" label="Resolving context" />}
        {preview && <>
          <p className="text-compact font-normal text-ink-soft">{preview.preview_note}</p>
          <FileList title="Mounted Files" files={preview.snapshot.mounted_files} />
          <FileList title="Reference Files" files={preview.snapshot.reference_files} />
          <ContextRules snapshot={preview.snapshot} />
          <ContextBoundaries boundaries={preview.enforcement} />
        </>}
      </DialogBody>
      <DialogFooter><Button variant="secondary" onPress={onClose}>Done</Button></DialogFooter>
    </DialogFrame>
  );
}
