// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { messageOf, request, RequestError, requestList } from "./request";
import { useAction } from "./useAction";
import { useLoaded } from "./useLoaded";

const answerWith = (response: Response) => vi.stubGlobal("fetch", vi.fn(async () => response));
afterEach(() => vi.unstubAllGlobals());

describe("request", () => {
  test("sends a body as JSON and returns the answer", async () => {
    answerWith(Response.json({ id: "a" }));
    await expect(request("/api/x", { method: "POST", body: { n: 1 } })).resolves.toEqual({ id: "a" });
    expect(fetch).toHaveBeenCalledWith("/api/x", expect.objectContaining({ method: "POST", body: '{"n":1}' }));
  });

  test("returns nothing for an answer without content", async () => {
    answerWith(new Response(null, { status: 204 }));
    await expect(request("/api/x")).resolves.toBeUndefined();
  });

  test("tells the server's reason, or what failed when there is none", async () => {
    answerWith(Response.json({ error: "Name is taken." }, { status: 409 }));
    await expect(request("/api/x")).rejects.toEqual(new RequestError("Name is taken.", 409));
    answerWith(new Response("oops", { status: 500 }));
    await expect(request("/api/x", { failure: "Could not save." })).rejects.toThrow("Could not save.");
  });

  test("recognises a server that is older than the page", async () => {
    answerWith(new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expect(request("/api/new")).rejects.toThrow(/older Engineer server/);
    answerWith(Response.json({}));
    await expect(requestList("/api/x")).rejects.toThrow(/older Engineer server/);
  });

  test("explains a lost connection in plain words", () => {
    expect(messageOf(new TypeError("Failed to fetch"))).toMatch(/Could not reach Engineer/);
  });
});

test("useAction runs one action at a time and keeps why it failed", async () => {
  const { result } = renderHook(useAction);
  let finish = () => {};
  const slow = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const second = vi.fn();
  let first!: Promise<boolean>;
  act(() => { first = result.current.run(slow); });
  expect(result.current.isPending).toBe(true);
  await act(async () => expect(await result.current.run(second)).toBe(false));
  expect(second).not.toHaveBeenCalled();
  await act(async () => { finish(); expect(await first).toBe(true); });

  await act(async () => { await result.current.run(async () => { throw new Error("No."); }); });
  expect(result.current.error).toBe("No.");
  expect(result.current.isPending).toBe(false);
});

test("useLoaded keeps the newest answer and what it had when a refresh fails", async () => {
  const finishers: ((value: string) => void)[] = [];
  const load = vi.fn(() => new Promise<string>((resolve) => finishers.push(resolve)));
  const { result, rerender } = renderHook(({ from }) => useLoaded(from), { initialProps: { from: load as () => Promise<string> } });
  act(() => void result.current.refresh());
  await act(async () => finishers[1]("new"));
  await act(async () => finishers[0]("old"));
  expect(result.current.data).toBe("new");

  rerender({ from: () => Promise.reject(new Error("Down.")) });
  await act(() => result.current.refresh());
  await waitFor(() => expect(result.current.error).toBe("Down."));
  expect(result.current.data).toBe("new");
});
