import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf } from "./request";

/** Loads something when the component appears, and again on `refresh`. A newer load always wins.
 *  Give the component a `key` when it should start over for something else. */
export function useLoaded<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const running = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    running.current?.abort();
    const { signal } = (running.current = new AbortController());
    setLoading(true);
    try {
      const next = await loadRef.current(signal);
      if (signal.aborted) return;
      setData(next);
      setError("");
    } catch (cause) {
      if (!signal.aborted) setError(messageOf(cause));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => running.current?.abort();
  }, [refresh]);

  return { data, error, isLoading, refresh };
}

export type Loaded<T> = ReturnType<typeof useLoaded<T>>;
