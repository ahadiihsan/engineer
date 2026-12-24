const OLD_SERVER = "This page is connected to an older Engineer server. Restart Engineer and reload the page.";

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: object;
  signal?: AbortSignal;
  /** Shown when the server gives no reason of its own. */
  failure?: string;
}

async function reasonFrom(response: Response): Promise<string | null> {
  const body: unknown = await response.json().catch(() => null);
  const reason = body && typeof body === "object" && "error" in body ? body.error : null;
  return typeof reason === "string" && reason ? reason : null;
}

/** Calls the Engineer server. Throws an error whose message can be shown to the user. */
export async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, signal, failure = "Engineer could not do this. Try again." } = options;
  const response = await fetch(url, {
    method,
    signal,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error((await reasonFrom(response)) ?? failure);
  if (response.status === 204) return undefined as T;
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error(OLD_SERVER);
  return (await response.json()) as T;
}

/** What to tell the user about something that was thrown. */
export function messageOf(error: unknown): string {
  if (error instanceof TypeError) return "Could not reach Engineer. Check that it is still running.";
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export const wasAborted = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";
