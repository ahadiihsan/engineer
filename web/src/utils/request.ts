const OLD_SERVER = "This page is connected to an older Engineer server. Restart Engineer and reload the page.";

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: object;
  signal?: AbortSignal;
  /** Shown when the server gives no reason of its own. */
  failure?: string;
}

/** The server answered, but could not do what was asked. */
export class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "RequestError";
  }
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
  if (!response.ok) throw new RequestError((await reasonFrom(response)) ?? failure, response.status);
  const type = response.headers.get("content-type") ?? "";
  // A server that does not know the address answers with the page itself.
  if (type.includes("text/html")) throw new Error(OLD_SERVER);
  return (type.includes("application/json") ? await response.json() : undefined) as T;
}

/** Like `request`, for a list. Anything else is an error, so a page never breaks on an unexpected answer. */
export async function requestList<T>(url: string, options?: RequestOptions): Promise<T[]> {
  const answer = await request<unknown>(url, options);
  if (!Array.isArray(answer)) throw new Error(OLD_SERVER);
  return answer as T[];
}

/** What to tell the user about something that was thrown. */
export function messageOf(error: unknown): string {
  if (error instanceof TypeError) return "Could not reach Engineer. Check that it is still running.";
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export const wasAborted = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";
