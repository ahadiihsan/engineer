// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IcmApiError } from "../api";
import { useDialogAction, useRunAction } from "./runActions";

afterEach(cleanup);

const conflict = () => Promise.reject(new IcmApiError(409, "The check is outdated"));

it("brings the page up to date when someone else was first, and still says what went wrong", async () => {
  const refresh = vi.fn(async () => {});
  const { result } = renderHook(() => useRunAction(refresh));
  let ok: boolean | undefined;
  await act(async () => { ok = await result.current.perform(conflict); });
  expect(ok).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(result.current.error).toBeInstanceOf(IcmApiError);

  await act(async () => { await result.current.perform(() => Promise.reject(new Error("offline"))); });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("leaves out of that what a person has to read first", async () => {
  const refresh = vi.fn(async () => {});
  const catchUp = vi.fn(async () => {});
  const { result } = renderHook(() => useRunAction(refresh, catchUp));
  await act(async () => { await result.current.perform(conflict); });
  expect([refresh.mock.calls.length, catchUp.mock.calls.length]).toEqual([0, 1]);
  await act(async () => { await result.current.reload(); });
  expect([refresh.mock.calls.length, catchUp.mock.calls.length]).toEqual([1, 1]);
});

it("shows what went wrong in a dialog only there", async () => {
  const refresh = vi.fn(async () => {});
  const { result } = renderHook(() => {
    const page = useRunAction(refresh);
    return { page, dialog: useDialogAction(page) };
  });
  await act(async () => { await result.current.dialog.perform(conflict); });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(result.current.dialog.error).toBeInstanceOf(IcmApiError);
  expect(result.current.page.error).toBeNull();
});
