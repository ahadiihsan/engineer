import { useMemo, useState } from "react";
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react";
import { Select } from "@/ds/Select";
import { TipLabel } from "../../fields";
import type { ActorProfile, NodeDef } from "../../types";
import { buildRoleCatalog, listAvailableRoles } from "./approverRoles";
import { NewNameForm } from "./NewNameForm";

const NEW_ROLE_VALUE = "__new_role__";

export function ApproverRolesField({
  value,
  actors,
  nodes,
  onChange,
}: {
  value: string[];
  actors: ActorProfile[];
  nodes: NodeDef[];
  onChange: (next: string[]) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newRole, setNewRole] = useState("");
  const [error, setError] = useState("");

  const roleCatalog = useMemo(() => buildRoleCatalog(actors, nodes), [actors, nodes]);

  const selectedSet = new Set(value.map((r) => r.trim()).filter(Boolean));
  const availableRoles = listAvailableRoles(roleCatalog, selectedSet);

  function addRole(role: string) {
    const trimmed = role.trim();
    if (!trimmed) return;
    if (selectedSet.has(trimmed)) return;
    onChange([...value, trimmed]);
  }

  function removeRole(role: string) {
    onChange(value.filter((item) => item !== role));
  }

  function cancelCreate() {
    setCreating(false);
    setNewRole("");
    setError("");
  }

  function commitCreate() {
    const trimmed = newRole.trim();
    if (!trimmed) {
      setError("Enter a role name.");
      return;
    }
    if (selectedSet.has(trimmed)) {
      cancelCreate();
      return;
    }
    addRole(trimmed);
    cancelCreate();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <TipLabel
          text="Who can approve"
          tip="Only actors holding one of these roles can approve or reject this gate. Leave empty to allow any reviewer."
        />
        {value.length > 0 && (
          <span className="text-micro text-ink-soft tabular-nums">
            {value.length} {value.length === 1 ? "role" : "roles"}
          </span>
        )}
      </div>

      {value.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {value.map((role) => {
            const meta = roleCatalog.get(role.trim());
            const actorCount = meta?.actorCount ?? 0;
            return (
              <li
                key={role}
                className="flex items-center justify-between gap-2 rounded-card border border-line bg-surface px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-compact text-ink">{role}</span>
                  <span className="shrink-0 text-micro font-normal text-ink-soft">
                    {actorCount > 0
                      ? `${actorCount} ${actorCount === 1 ? "actor" : "actors"}`
                      : meta?.source ?? "Custom role"}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove role ${role}`}
                  onClick={() => removeRole(role)}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft transition-colors duration-150 hover:bg-fail/8 hover:text-fail outline-none focus-visible:ring-2 focus-visible:ring-ink"
                >
                  <RiDeleteBinLine aria-hidden className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-card border border-dashed border-line px-3 py-2.5 text-caption font-normal text-ink-soft">
          No role restriction yet. Any authorized reviewer can approve this step.
        </p>
      )}

      <Select
        label="Add approver role"
        isLabelHidden
        placeholder="Add role from list…"
        size="small"
        value={null}
        options={[
          ...availableRoles.map(([role, meta]) => ({
            id: role,
            label: role,
            description: meta.actorCount > 0
              ? `${meta.actorCount} ${meta.actorCount === 1 ? "actor" : "actors"}`
              : meta.source,
          })),
          { id: NEW_ROLE_VALUE, label: "New role…", icon: <RiAddLine aria-hidden className="size-3.5 shrink-0" /> },
        ]}
        onChange={(key) => {
          if (key === NEW_ROLE_VALUE) {
            setCreating(true);
            setNewRole("");
            setError("");
            return;
          }
          addRole(key);
        }}
      />

      {creating && (
        <NewNameForm
          label="New approver role name"
          placeholder="e.g., security_lead"
          value={newRole}
          error={error}
          onChange={(next) => {
            setNewRole(next);
            if (error) setError("");
          }}
          onCommit={commitCreate}
          onCancel={cancelCreate}
        />
      )}
    </div>
  );
}
