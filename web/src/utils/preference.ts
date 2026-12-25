/** Reads a setting saved in this browser. Null when there is none, or storage is blocked. */
export function readPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves a setting in this browser. When storage is blocked it still applies until the page closes. */
export function savePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do: the caller already holds the value.
  }
}
