import { useState } from "react";
import { RiArrowRightLine, RiDeleteBinLine } from "@remixicon/react";
import { ErrorNotice } from "../fields";
import type { EdgeDef, NodeDef } from "../types";
import {
  defaultCompareDraft,
  fromExpression,
  initialForwardMode,
  previewDraft,
  toExpression,
  type ConditionDraft,
  type ForwardMode,
} from "./conditions/conditionDraft";
import { ConditionEditor } from "./conditions/ConditionEditor";
import { ConnectionKindPicker } from "./conditions/ConnectionKindPicker";
import { ForwardModePicker } from "./conditions/ForwardModePicker";
import { RouteNodePill } from "./conditions/RouteNodePill";
import { getUpstreamNodes } from "./inspector/upstreamNodes";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

export function EdgeConditionModal({ edge, nodes, edges = [], onSave, onRemove, onClose }: {
  edge: EdgeDef;
  nodes: NodeDef[];
  edges?: EdgeDef[];
  onSave: (next: EdgeDef) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(edge);
  const [forwardMode, setForwardMode] = useState<ForwardMode>(() => initialForwardMode(edge));
  const [condition, setCondition] = useState<ConditionDraft>(() => {
    return edge.condition && edge.condition.type !== "always"
      ? fromExpression(edge.condition)
      : defaultCompareDraft("governance.decision");
  });
  const [priority, setPriority] = useState(String(edge.priority));
  const [error, setError] = useState("");

  const sourceNode = nodes.find(({ id }) => id === edge.from);
  const targetNode = nodes.find(({ id }) => id === edge.to);
  const producerNodes = [
    ...(sourceNode ? [sourceNode] : []),
    ...getUpstreamNodes(edge.from, nodes, edges),
  ];
  const sourceKind = sourceNode?.kind.type;
  const isDecisionSource = sourceKind === "decision";
  const isSplitSource = sourceKind === "split";
  const isStartSource = sourceKind === "start";
  const supportsDefault = (!isSplitSource && !isStartSource) || edge.is_default;
  const showPriority = isDecisionSource || draft.kind === "revision" || edge.priority !== 0;

  function save() {
    const number = Number(priority);
    if (!priority.trim() || !Number.isInteger(number) || number < -2147483648 || number > 2147483647) {
      setError("Enter a whole-number priority within the signed 32-bit range.");
      return;
    }
    try {
      const forward = draft.kind === "forward";
      const isDefault = forward && supportsDefault && forwardMode === "default";
      const nextCondition = forward && forwardMode === "condition" ? toExpression(condition) : null;
      onSave({
        ...draft,
        label: draft.label?.trim() || null,
        priority: number,
        is_default: isDefault,
        condition: nextCondition,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const sourceHint = draft.kind === "revision"
    ? null
    : isDecisionSource
      ? "Decision checks outgoing branches from lowest priority number to highest and follows only the first match."
      : isSplitSource
        ? "Split starts every matching outgoing branch in parallel at the same time."
        : "Leave this as Always for a normal step-to-step transition, or add a condition for conditional routing.";

  const previewText = draft.kind === "revision"
    ? `Rewinds back to ${targetNode?.name ?? edge.to} when revision is requested.`
    : forwardMode === "default"
      ? `Runs only when no other outgoing branch from ${sourceNode?.name ?? edge.from} matches.`
      : forwardMode === "always"
        ? `Always continues from ${sourceNode?.name ?? edge.from} to ${targetNode?.name ?? edge.to}.`
        : `Runs when ${previewDraft(condition, nodes)}.`;

  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="medium" className="max-w-160">
      <DialogHeader title="Edit connection">
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <RouteNodePill node={sourceNode} fallbackId={edge.from} />
          <RiArrowRightLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
          <RouteNodePill node={targetNode} fallbackId={edge.to} />
          {draft.kind === "revision" && (
            <Tag tone="strong" className="ms-1 rounded-full px-2 py-0.5">
              Revision
            </Tag>
          )}
        </div>
      </DialogHeader>

      <DialogBody className="flex flex-col gap-3.5">
        {error && <ErrorNotice message={error} />}

        <ConnectionKindPicker value={draft.kind} onChange={(kind) => setDraft({ ...draft, kind })} />

        <div className={cx("grid grid-cols-1 gap-3", showPriority && "sm:grid-cols-[1fr_164px]")}>
          <TextField
            label="Label (optional)"
            size="small"
            placeholder={isDecisionSource ? "e.g. Approved, Needs work" : "Shown on the line between nodes"}
            value={draft.label ?? ""}
            onChange={(label) => setDraft({ ...draft, label })}
          />
          {showPriority && (
            <TextField
              label={isDecisionSource ? "Priority (low first)" : "Priority"}
              size="small"
              type="number"
              value={priority}
              onChange={setPriority}
            />
          )}
        </div>

        {draft.kind === "forward" ? (
          <div className="flex flex-col gap-2.5 border-t border-line pt-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-compact text-ink">When should this connection run?</span>
              {sourceHint && (
                <p className="text-caption font-normal text-ink-soft">{sourceHint}</p>
              )}
            </div>

            <ForwardModePicker
              value={forwardMode}
              isDecisionSource={isDecisionSource}
              supportsDefault={supportsDefault}
              onChange={setForwardMode}
            />

            {forwardMode === "condition" && (
              <ConditionEditor draft={condition} nodes={nodes} producerNodes={producerNodes} onChange={setCondition} />
            )}

            <p className="rounded-card border border-line bg-ground/55 px-3 py-2 text-caption font-normal text-ink-soft">
              <span className="font-medium text-ink">Summary:</span> {previewText}
            </p>
          </div>
        ) : (
          <div className="rounded-card border border-line bg-ink/3 px-3.5 py-2.5 text-caption font-normal text-ink-soft">
            <span className="font-medium text-ink">Revision target:</span>{" "}
            {previewText} Make sure the target node is an earlier forward ancestor in this workflow.
          </div>
        )}
      </DialogBody>

      <DialogFooter className="sm:justify-between">
        <Button
          variant="quiet"
          size="small"
          icon={RiDeleteBinLine}
          className="text-ink-soft hover:bg-fail/8 hover:text-fail"
          onPress={onRemove}
        >
          Remove connection
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <Button variant="secondary" size="small" onPress={onClose}>Cancel</Button>
          <Button variant="primary" size="small" onPress={save}>Apply</Button>
        </div>
      </DialogFooter>
    </DialogFrame>
  );
}
