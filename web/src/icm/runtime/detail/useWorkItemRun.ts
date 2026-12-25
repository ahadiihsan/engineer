import { useCallback, useEffect, useRef, useState } from "react";
import * as icmApi from "../../api";
import type { IcmWorkItem, ManagedTask, RunDetailDto } from "../../types";

/** A work item's run and its tasks, loaded together again whenever `change` moves on. */
export function useWorkItemRun({ workspaceId, itemId, runId, change }: {
  workspaceId: string;
  itemId: string;
  runId: string | null;
  change: number;
}) {
  const [snapshot, setSnapshot] = useState<{ run: RunDetailDto; tasks: ManagedTask[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!runId) {
      setSnapshot(null);
      setError(null);
      return;
    }
    const request = ++generation.current;
    const query = { work_item_id: itemId };
    try {
      const [run, tasks] = await Promise.all([
        icmApi.getRun(workspaceId, runId, query),
        icmApi.listTasks(workspaceId, runId, query),
      ]);
      if (request === generation.current) {
        setSnapshot({ run, tasks });
        setError(null);
      }
    } catch (err) {
      if (request === generation.current) {
        setError(err);
        throw err;
      }
    }
  }, [workspaceId, itemId, runId]);

  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh, change]);
  useEffect(() => () => { generation.current++; }, []);

  return {
    snapshot,
    error,
    setError,
    refresh,
    setWorkItem: (work_item: IcmWorkItem) =>
      setSnapshot((prev) => (prev ? { ...prev, run: { ...prev.run, work_item } } : prev)),
  };
}
