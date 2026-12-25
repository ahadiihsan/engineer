import { RiDeleteBinLine, RiStarFill, RiStarLine, RiUserLine } from "@remixicon/react";
import type { ActorProfile } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import type { KeyedItem } from "./shared";
import { StringListEditor } from "./StringListEditor";
import type { ActorDirectoryEditor } from "./useActorDirectory";

/** One actor of actors.yaml, with its fields. */
export function ActorCard({
  directory,
  entry: { key, value: actor },
  idx,
}: {
  directory: ActorDirectoryEditor;
  entry: KeyedItem<ActorProfile>;
  idx: number;
}) {
  const { defaultActorId, savingActors, handleSelectDefaultActor, removeActor, updateActor } = directory;
  const isDefault =
    actor.id.trim().length > 0 && defaultActorId === actor.id.trim();

  return (
    <section
      className="flex flex-col gap-4 rounded-panel border border-line-strong bg-surface p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <RiUserLine
            className="size-4 shrink-0 text-ink-soft"
            aria-hidden
          />
          <span className="truncate text-heading text-ink">
            {actor.name.trim() || actor.id.trim() || `Actor ${idx + 1}`}
          </span>
          {isDefault && (
            <Tag
              tone="outline"
              className="rounded-md px-1.5 py-0.5"
            >
              Default
            </Tag>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={isDefault ? "secondary" : "quiet"}
            size="tiny"
            icon={isDefault ? RiStarFill : RiStarLine}
            isDisabled={savingActors || !actor.id.trim()}
            onPress={() =>
              handleSelectDefaultActor(isDefault ? null : actor.id)
            }
          >
            {isDefault ? "Default Actor" : "Set Default"}
          </Button>
          <IconButton
            variant="quiet"
            size="tiny"
            icon={RiDeleteBinLine}
            label={`Remove actor ${actor.name || actor.id || idx + 1}`}
            isDisabled={savingActors}
            onPress={() => removeActor(key)}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label="Actor ID"
          placeholder="alice"
          size="small"
          inputClassName="font-mono text-caption font-normal [direction:ltr]"
          isRequired
          isDisabled={savingActors}
          value={actor.id}
          onChange={(id) => updateActor(key, { id })}
        />
        <TextField
          label="Display Name"
          placeholder="Alice Engineer"
          size="small"
          isRequired
          isDisabled={savingActors}
          value={actor.name}
          onChange={(name) => updateActor(key, { name })}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-caption text-ink-soft">
          Advisory Roles
        </span>
        <StringListEditor
          ariaLabel={`Actor ${idx + 1} advisory role`}
          items={actor.roles}
          onChange={(roles) => updateActor(key, { roles })}
          placeholder="e.g. tech_lead, reviewer, owner"
          emptyText="No advisory roles assigned."
          mono
          tone="outline"
          disabled={savingActors}
        />
      </div>

      <TextField
        label="Description"
        placeholder="Optional notes on responsibilities or scope…"
        rows={2}
        growsWithText
        size="small"
        isDisabled={savingActors}
        value={actor.description}
        onChange={(description) => updateActor(key, { description })}
      />
    </section>
  );
}
