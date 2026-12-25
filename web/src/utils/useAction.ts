import { useCallback, useRef, useState } from "react";
import { messageOf } from "./request";

/** Runs one thing the user asked for, never twice at once, and keeps why it failed. */
export function useAction() {
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState("");
  const isRunning = useRef(false);

  /** True when the action worked. */
  const run = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    if (isRunning.current) return false;
    isRunning.current = true;
    setPending(true);
    setError("");
    try {
      await action();
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    } finally {
      isRunning.current = false;
      setPending(false);
    }
  }, []);

  const clearError = useCallback(() => setError(""), []);
  return { run, isPending, error, clearError };
}
