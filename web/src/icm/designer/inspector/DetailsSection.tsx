import { TextField } from "@/ds/TextField";
import type { NodeDef } from "../../types";
import { UNGROUPED_COLUMN } from "../boardColumns";
import { BehaviorFields } from "./BehaviorFields";
import { BoardColumnField } from "./BoardColumnField";
import { detailsDescriptions, isRoutingKind } from "./inspectorModel";
import { Section } from "./Section";

export function DetailsSection({ node, boardGroups, onAddBoardGroup, onChange }: {
  node: NodeDef;
  boardGroups?: string[];
  onAddBoardGroup?: (name: string) => void;
  onChange: (patch: Partial<NodeDef>) => void;
}) {
  const kind = node.kind.type;
  const isStart = kind === "start";
  const isRouting = isRoutingKind(kind);

  const boardColumnSelect = boardGroups ? (
    <BoardColumnField
      value={node.board_group}
      boardGroups={boardGroups}
      onChange={(board_group) => onChange({ board_group })}
      onAddBoardGroup={onAddBoardGroup}
    />
  ) : null;

  return (
    <Section
      title="Details"
      description={detailsDescriptions[kind]}
    >
      <TextField
        label="Name"
        size="small"
        value={node.name}
        onChange={(name) => onChange({ name })}
      />
      <TextField
        label="Description (optional)"
        size="small"
        rows={isRouting ? 2 : 3}
        placeholder={isStart ? "Optional note about when this workflow is used…" : "Short summary shown to reviewers and operators…"}
        value={node.description}
        onChange={(description) => onChange({ description })}
      />
      {!isRouting && <BehaviorFields node={node} onChange={onChange} />}
      {kind === "task" && (boardColumnSelect ?? (
        <TextField
          label="Board group"
          size="small"
          value={node.board_group ?? ""}
          onChange={(board_group) => onChange({ board_group: board_group.trim() || null })}
        />
      ))}
      {isRouting && (
        <div className="flex flex-col gap-1.5">
          {boardColumnSelect}
          {isStart && (
            <p className="text-micro font-normal text-ink-soft">
              Optional. Keep as {UNGROUPED_COLUMN} to hide Start from the Runs board, or place it in a column for layout.
            </p>
          )}
        </div>
      )}
    </Section>
  );
}
