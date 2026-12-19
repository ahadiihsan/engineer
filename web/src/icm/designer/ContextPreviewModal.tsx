import { useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import * as icmApi from "../api";
import { Choice, ErrorNotice, readable } from "../fields";
import type { ContextSnapshot, EnforcementBoundaryLevel, EnforcementBoundarySummary, IcmWorkItem, NodeDef, PolicyPreviewResponse, ResolvedFile } from "../types";

export function BoundaryBadge({ level }: { level: EnforcementBoundaryLevel }) {
  return (
    <Chip variant="caption" color={level === "enforced" ? "lime" : "yellow"}>
      {level === "advisory_local" ? "AdvisoryLocal" : readable(level)}
    </Chip>
  );
}

export function ContextBoundaries({ boundaries }: { boundaries: EnforcementBoundarySummary[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {boundaries.map((boundary) => <li key={boundary.boundary} className="flex flex-col items-start gap-1">
        <div className="flex flex-wrap items-center gap-2 text-body-medium">
          {readable(boundary.boundary)} <BoundaryBadge level={boundary.level} />
        </div>
        <p className="text-body-2-regular text-text-secondary">{boundary.description}</p>
      </li>)}
    </ul>
  );
}

function FileList({ title, files }: { title: string; files: ResolvedFile[] }) {
  return <section className="flex flex-col gap-1">
    <h3 className="text-headline-semibold">{title}</h3>
    {!files.length && <p className="text-body-2-regular text-text-secondary">None resolved</p>}
    {files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2 text-body-2-regular">
      <span className="break-all">{file.logical_source}</span>
      <BoundaryBadge level={file.enforcement} />
      <span className="break-all text-text-secondary">{file.resolved_path}</span>
    </div>)}
  </section>;
}

export function ContextRules({ snapshot }: { snapshot: ContextSnapshot }) {
  return <>
    <section className="flex flex-col gap-2">
      <h3 className="text-headline-semibold">Excluded Patterns</h3>
      <div className="break-all text-body-2-regular">Excluded: {snapshot.excluded_paths.join(", ") || "None"}</div>
      <div className="break-all text-body-2-regular">Hard-excluded: {snapshot.hard_excluded_paths.join(", ") || "None"}</div>
    </section>
    <section className="flex flex-col gap-2">
      <h3 className="text-headline-semibold">Repository Targets</h3>
      {!snapshot.targets.length && <p className="text-body-2-regular text-text-secondary">No targets resolved</p>}
      {snapshot.targets.map((target) => <div key={target.repo} className="flex flex-col gap-1 rounded-xl border border-separator-border p-3 text-body-2-regular">
        <div className="flex flex-wrap items-center gap-2 text-body-medium">
          {target.repo} · {readable(target.mode)} <BoundaryBadge level={target.enforcement} />
        </div>
        <p className="break-all">Allowed: {target.allowed_paths.join(", ") || "Entire repository"}</p>
        <p className="break-all">Excluded: {target.excluded_paths.join(", ") || "None"}</p>
        {target.clamped_by_profile && <p className="text-text-secondary">Access limited by execution profile.</p>}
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
    <Modal isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="xl">
      <ModalHeader title={`Context Preview · ${node.name}`}
        description="Non-binding dry run. Context is resolved again for each real node attempt." />
      <ModalBody className="flex flex-col gap-4">
        <Choice label="Preview with work item" value={itemKey} onChange={setItemKey}
          options={[["sample", "No work item"], ...items.map((item): [string, string] => [`item:${item.id}`, item.title])]} />
        {itemError && <ErrorNotice message={itemError} />}
        {error && <ErrorNotice message={error} />}
        {!preview && !error && <Spinner size="md" aria-label="Resolving context" />}
        {preview && <>
          <p className="text-body-2-regular text-text-secondary">{preview.preview_note}</p>
          <FileList title="Mounted Files" files={preview.snapshot.mounted_files} />
          <FileList title="Reference Files" files={preview.snapshot.reference_files} />
          <ContextRules snapshot={preview.snapshot} />
          <ContextBoundaries boundaries={preview.enforcement} />
        </>}
      </ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose}>Done</Button></ModalFooter>
    </Modal>
  );
}
