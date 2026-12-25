import { useCallback, useEffect, useMemo, useState } from "react";
import { getActors, saveActors } from "../api";
import type { ActorDirectory, ActorProfile } from "../types";
import { useScrollFade } from "@/ds/ScrollFade";
import {
  actorListComparableJson,
  readStoredDefaultActor,
  validateActorProfiles,
  writeStoredDefaultActor,
} from "./actorDirectory";
import type { Feedback } from "./FeedbackBanner";
import { errorMessage, makeClientKey, type KeyedItem } from "./shared";

/**
 * The actors tab: the actors of a workspace, their unsaved edits, and the default actor of this browser.
 * Called above the tabs, because a tab is unmounted while the other one is shown and its unsaved edits must stay.
 */
export function useActorDirectory(workspaceId: string) {
  const hasWorkspace = Boolean(workspaceId);

  const [actors, setActors] = useState<KeyedItem<ActorProfile>[]>([]);
  const [actorsBaseline, setActorsBaseline] = useState<ActorProfile[]>([]);
  const [defaultActorId, setDefaultActorId] = useState<string | null>(() =>
    readStoredDefaultActor(workspaceId),
  );
  const [loadingActors, setLoadingActors] = useState(true);
  const [actorsError, setActorsError] = useState<string | null>(null);
  const [savingActors, setSavingActors] = useState(false);
  const [actorsFeedback, setActorsFeedback] = useState<Feedback | null>(null);

  const actorsFade = useScrollFade();

  const plainActors = useMemo(() => actors.map((a) => a.value), [actors]);

  const isActorsDirty = useMemo(() => {
    return actorListComparableJson(plainActors) !== actorListComparableJson(actorsBaseline);
  }, [plainActors, actorsBaseline]);

  const refreshActors = useCallback(async () => {
    if (!hasWorkspace) {
      setActors([]);
      setActorsBaseline([]);
      setActorsError(null);
      setLoadingActors(false);
      return;
    }
    setLoadingActors(true);
    setActorsError(null);
    try {
      const directory = await getActors(workspaceId);
      const loaded = (directory.actors ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        roles: [...(a.roles ?? [])],
        description: a.description ?? "",
      }));
      setActors(loaded.map((value) => ({ key: makeClientKey("act"), value })));
      setActorsBaseline(loaded);
    } catch (err) {
      setActorsError(errorMessage(err, "Failed to load actors.yaml."));
    } finally {
      setLoadingActors(false);
    }
  }, [workspaceId]);

  // Initial load and reload when workspaceId changes
  useEffect(() => {
    setActorsFeedback(null);
    setDefaultActorId(hasWorkspace ? readStoredDefaultActor(workspaceId) : null);
    void refreshActors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const handleAddActor = () => {
    setActors((prev) => [
      ...prev,
      {
        key: makeClientKey("act"),
        value: {
          id: "",
          name: "",
          roles: [],
          description: "",
        },
      },
    ]);
    setActorsFeedback(null);
  };

  const updateActor = (key: string, patch: Partial<ActorProfile>) => {
    setActors((prev) =>
      prev.map((entry) =>
        entry.key === key
          ? { ...entry, value: { ...entry.value, ...patch } }
          : entry,
      ),
    );
  };

  const removeActor = (key: string) => {
    const removed = actors.find((a) => a.key === key)?.value;
    setActors((prev) => prev.filter((entry) => entry.key !== key));
    if (removed && defaultActorId === removed.id) {
      setDefaultActorId(null);
      writeStoredDefaultActor(workspaceId, null);
    }
  };

  const handleSelectDefaultActor = (actorId: string | null) => {
    const normalized = actorId && actorId.trim() ? actorId.trim() : null;
    setDefaultActorId(normalized);
    writeStoredDefaultActor(workspaceId, normalized);
  };

  const handleSaveActors = async () => {
    const payloadActors: ActorProfile[] = plainActors.map((a) => ({
      id: a.id.trim(),
      name: a.name.trim(),
      roles: a.roles.map((r) => r.trim()).filter(Boolean),
      description: a.description.trim(),
    }));
    const validationError = validateActorProfiles(payloadActors);
    if (validationError) {
      setActorsFeedback({ tone: "error", message: validationError });
      return;
    }

    setSavingActors(true);
    setActorsFeedback(null);
    try {
      const directory: ActorDirectory = {
        enforcement: "advisory_local",
        actors: payloadActors,
      };
      const saved = await saveActors(workspaceId, directory);
      const savedActors = (saved.actors ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        roles: [...(a.roles ?? [])],
        description: a.description ?? "",
      }));
      setActors(savedActors.map((value) => ({ key: makeClientKey("act"), value })));
      setActorsBaseline(savedActors);

      // Keep local default actor valid if renamed/removed
      if (
        defaultActorId &&
        !savedActors.some((a) => a.id === defaultActorId)
      ) {
        handleSelectDefaultActor(null);
      }

      setActorsFeedback({
        tone: "success",
        message: `Saved ${savedActors.length} local actor${savedActors.length === 1 ? "" : "s"} to actors.yaml.`,
      });
    } catch (err) {
      setActorsFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to save actors.yaml."),
      });
    } finally {
      setSavingActors(false);
    }
  };

  const handleRevertActors = () => {
    setActors(actorsBaseline.map((value) => ({ key: makeClientKey("act"), value })));
    setActorsFeedback(null);
  };

  return {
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
    updateActor,
    removeActor,
    handleSelectDefaultActor,
    handleSaveActors,
    handleRevertActors,
    actorsFade,
  };
}

export type ActorDirectoryEditor = ReturnType<typeof useActorDirectory>;
