import { RiAddLine, RiArrowGoBackLine, RiInformationLine, RiRefreshLine, RiSaveLine, RiUserLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { ScrollFade } from "@/ds/ScrollFade";
import { Select } from "@/ds/Select";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";
import { ActorCard } from "./ActorCard";
import { FeedbackBanner } from "./FeedbackBanner";
import type { ActorDirectoryEditor } from "./useActorDirectory";

const NO_DEFAULT_ACTOR = "__none__";

/** The actors of a workspace and the default actor of this browser. */
export function ActorsTab({ directory }: { directory: ActorDirectoryEditor }) {
  const {
    actors,
    plainActors,
    isActorsDirty,
    defaultActorId,
    loadingActors,
    actorsError,
    savingActors,
    actorsFeedback,
    setActorsFeedback,
    refreshActors,
    handleAddActor,
    handleSelectDefaultActor,
    handleSaveActors,
    handleRevertActors,
    actorsFade,
  } = directory;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ground">
      {/* Action Bar */}
      <div className="shrink-0 border-b border-line bg-surface px-6 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-title text-ink">
              Participants &amp; Roles (actors.yaml)
            </h2>
            <Tag
              tone="strong"
              className="gap-1.5 rounded-md px-2 py-0.5"
            >
              <RiInformationLine className="size-3.5 shrink-0" aria-hidden />
              <span>Local Advisory Roles (v1 — documentary provenance, not RBAC)</span>
            </Tag>
            {isActorsDirty && (
              <Tag
                tone="strong"
                className="rounded-md px-1.5 py-0.5"
              >
                Unsaved changes
              </Tag>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isActorsDirty && (
              <Button
                variant="quiet"
                size="small"
                icon={RiArrowGoBackLine}
                isDisabled={savingActors}
                onPress={handleRevertActors}
              >
                Revert
              </Button>
            )}
            <Button
              variant="secondary"
              size="small"
              icon={RiAddLine}
              isDisabled={loadingActors || savingActors}
              onPress={handleAddActor}
            >
              Add Actor
            </Button>
            <Button
              variant="primary"
              size="small"
              icon={RiSaveLine}
              isDisabled={loadingActors || savingActors || !isActorsDirty}
              onPress={() => void handleSaveActors()}
            >
              {savingActors ? "Saving…" : "Save Actors"}
            </Button>
          </div>
        </div>

        {actorsFeedback && (
          <div className="mt-3">
            <FeedbackBanner
              feedback={actorsFeedback}
              onDismiss={() => setActorsFeedback(null)}
            />
          </div>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        <div
          onScroll={actorsFade.onScroll}
          className="h-full overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto flex max-w-4xl flex-col gap-5 pb-8">
            {/* Honest v1 Advisory Notice */}
            <div className="flex items-start gap-3 rounded-panel border border-line bg-ink/6 p-4 text-ink">
              <RiInformationLine
                className="mt-0.5 size-5 shrink-0"
                aria-hidden
              />
              <div className="flex flex-col gap-1">
                <p className="text-label">
                  Local Advisory Roles (v1 — documentary provenance, not RBAC)
                </p>
                <p className="text-compact font-normal">
                  In v1 there is no multi-user authentication server. Entries in{" "}
                  <code className="font-mono text-caption">actors.yaml</code>{" "}
                  are always saved with enforcement{" "}
                  <code className="font-mono text-caption">advisory_local</code>{" "}
                  and record who approved or revised nodes for local audit history.
                </p>
              </div>
            </div>

            {/* Default Actor Local Preference */}
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-panel border border-line-strong bg-surface p-5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <h3 className="text-heading text-ink">
                  Default Actor (this browser)
                </h3>
                <p className="text-compact font-normal text-ink-soft">
                  Local UI convenience stored in browser storage for pre-filling governance actions; not written into{" "}
                  <code className="font-mono text-caption">actors.yaml</code>.
                </p>
              </div>

              <Select
                label="Default actor"
                isLabelHidden
                placeholder="No default selected"
                size="small"
                value={defaultActorId ?? NO_DEFAULT_ACTOR}
                isDisabled={loadingActors || plainActors.every((a) => !a.id.trim())}
                options={[
                  { id: NO_DEFAULT_ACTOR, label: "None" },
                  ...plainActors
                    .filter((a) => a.id.trim().length > 0)
                    .map((a) => ({ id: a.id, label: a.name.trim() ? `${a.name} (${a.id})` : a.id })),
                ]}
                onChange={(id) => handleSelectDefaultActor(id === NO_DEFAULT_ACTOR ? null : id)}
                className="min-w-52"
              />
            </section>

            {/* Actor Directory List */}
            {loadingActors ? (
              <div className="flex items-center justify-center gap-2 rounded-panel border border-line-strong bg-surface py-12 text-body text-ink-soft">
                <Spinner size="medium" label="Loading actors" />
                <span>Loading actors.yaml…</span>
              </div>
            ) : actorsError ? (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-panel border border-fail bg-fail/8 p-5 text-fail"
              >
                <p className="text-label">{actorsError}</p>
                <div>
                  <Button
                    variant="secondary"
                    size="small"
                    icon={RiRefreshLine}
                    onPress={() => void refreshActors()}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : actors.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-panel border border-dashed border-line bg-surface px-6 py-10 text-center">
                <RiUserLine
                  className="size-8 text-ink-soft"
                  aria-hidden
                />
                <div className="flex flex-col gap-1">
                  <h3 className="text-heading text-ink">
                    No local actors defined
                  </h3>
                  <p className="text-compact font-normal text-ink-soft">
                    Add local human or reviewer profiles with advisory roles for documentary provenance.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiAddLine}
                  onPress={handleAddActor}
                >
                  Add First Actor
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {actors.map((entry, idx) => (
                  <ActorCard key={entry.key} directory={directory} entry={entry} idx={idx} />
                ))}
              </div>
            )}
          </div>
        </div>
        <ScrollFade
          progress={actorsFade.progress}
          on="ground"
        />
      </div>
    </div>
  );
}
