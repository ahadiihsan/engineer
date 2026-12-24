import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { ActorProfile, ContextPolicyDef, PolicySummary } from "../types";

interface SentRequest {
  method: string;
  url: string;
  body: unknown;
}

type Answer = Response | Promise<Response>;

export function policy(id: string, patch: Partial<ContextPolicyDef> = {}): ContextPolicyDef {
  return {
    id,
    scope: "workspace",
    name: `${id} name`,
    description: "",
    version: 0,
    mount: [],
    reference: [],
    exclude: [],
    hard_exclude: [],
    targets: [],
    instruction_constraints: [],
    updated_at: null,
    ...patch,
  };
}

function summaryOf(draft: ContextPolicyDef, versions: number[]): PolicySummary {
  return {
    id: draft.id,
    scope: draft.scope,
    name: draft.name,
    description: draft.description,
    has_draft: true,
    latest_version: versions.at(-1) ?? null,
    versions,
  };
}

/** Answers the policy and actor requests from memory and keeps what was sent. */
export function startServer(initial: { drafts?: ContextPolicyDef[]; actors?: ActorProfile[] } = {}) {
  const drafts = new Map((initial.drafts ?? []).map((draft) => [`${draft.scope}/${draft.id}`, draft]));
  const versions = new Map<string, number[]>();
  const requests: SentRequest[] = [];
  const server = {
    drafts,
    versions,
    requests,
    actors: initial.actors ?? [],
    /** Answers a request itself, or returns nothing to let the server answer. */
    intercept: (_method: string, _url: string): Answer | undefined => undefined,
    sent: (method: string, part: string) =>
      requests.filter((request) => request.method === method && request.url.includes(part)),
  };

  const answer = (method: string, url: string, body: unknown): Answer => {
    if (url.includes("/actors")) {
      if (method === "PUT") server.actors = (body as { actors: ActorProfile[] }).actors;
      return Response.json({ enforcement: "advisory_local", actors: server.actors });
    }
    if (method === "POST" && url === "/api/icm/policies") {
      const created = (body as { policy: ContextPolicyDef }).policy;
      drafts.set(`${created.scope}/${created.id}`, created);
      return Response.json(created);
    }
    const [, key, action] = /^\/api\/icm\/policies\/([^/]+\/[^/]+)\/(draft|publish)/.exec(url) ?? [];
    if (key && action === "publish") {
      const next = [...(versions.get(key) ?? []), (versions.get(key)?.length ?? 0) + 1];
      versions.set(key, next);
      return Response.json({ ...drafts.get(key), version: next.length });
    }
    if (key) {
      if (method === "PUT") drafts.set(key, body as ContextPolicyDef);
      return Response.json(drafts.get(key));
    }
    if (url.startsWith("/api/icm/policies?")) {
      return Response.json([...drafts].map(([id, draft]) => summaryOf(draft, versions.get(id) ?? [])));
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  };

  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, url, body });
    return server.intercept(method, url) ?? answer(method, url, body);
  }));
  return server;
}

export const failure = (message: string) => Response.json({ error: message }, { status: 500 });

export const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
export const click = (name: string | RegExp) => fireEvent.click(button(name));
export const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
export const type = (name: string | RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
export const openTab = (name: string | RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

/** Adds an entry to one of the lists of texts, with the Enter key. */
export function addEntry(name: string | RegExp, value: string) {
  type(name, value);
  fireEvent.keyDown(field(name), { key: "Enter" });
}

/** Opens a select and picks one of its options. */
export function pick(select: string | RegExp, option: string) {
  click(select);
  fireEvent.click(screen.getByRole("option", { name: option }));
}
