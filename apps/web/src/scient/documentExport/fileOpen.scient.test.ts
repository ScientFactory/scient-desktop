import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  hostRightPanel,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  showPanelOnPage,
  useRightPanelStore,
} from "~/rightPanelStore";

import { registerActiveSurfaceDeparture } from "~/scient/fileSurfaces/activeSurfaceDeparture";
import * as entities from "~/state/entities";
import { makeThreadFixture } from "~/test-fixtures";
import { executeScientDocumentHostRequest } from "./documentHost";

const environmentId = EnvironmentId.make("first");
const threadId = ThreadId.make("caller");
const ref = { environmentId, threadId };
const path = "test papers/עברית.docx";
const open = (signal?: AbortSignal) =>
  executeScientDocumentHostRequest(
    environmentId,
    null,
    {
      requestId: "test",
      threadId,
      operation: "documentFilePresent",
      timeoutMs: 10_000,
      input: { relativePath: path },
    },
    signal,
  );
const state = () => useRightPanelStore.getState();
const selected = () => selectActiveRightPanelSurface(state().byThreadKey, ref);
afterEach(() => {
  vi.unstubAllGlobals();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
});

it("selects a kept file in the requesting panel without replacing another preview or navigating", async () => {
  const other = { ...ref, environmentId: EnvironmentId.make("second") };
  state().openFile(other, path);
  state().openFile(other, "notes.txt");
  state().openFile(ref, "paper.md", undefined, "preview");
  const goToPage = vi.fn();
  const dispose = showPanelOnPage(ref, goToPage);
  try {
    await expect(open()).resolves.toEqual({ relativePath: path });
    expect(selected()).toMatchObject({ kind: "file", relativePath: path });
    expect(selectThreadRightPanelState(state().byThreadKey, ref).surfaces).toHaveLength(2);
    expect(selectActiveRightPanelSurface(state().byThreadKey, other)?.id).toBe("file:notes.txt");
    expect(goToPage).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("refocuses the same tab with its reveal intact, even after the panel was closed", async () => {
  state().openFile(ref, path, 14, "preview");
  const initial = selected();
  state().openFile(ref, "notes.txt");
  state().close(ref);
  await open();
  await open();
  expect(selected()).toEqual({ ...initial, tabMode: undefined });
  expect(selectThreadRightPanelState(state().byThreadKey, ref).surfaces).toHaveLength(2);
});

it("does not open a tab for a cancelled request", async () => {
  await expect(open(AbortSignal.abort())).rejects.toThrow();
  expect(selected()).toBeNull();
});

it("keeps a hosted thread's path distinct from the same name in its parent's folder", async () => {
  const parent = { ...ref, threadId: ThreadId.make("parent") };
  using _hosted = { [Symbol.dispose]: hostRightPanel(ref, parent) };
  using _shell = vi
    .spyOn(entities, "readThreadShell")
    .mockImplementation(({ threadId: id }) =>
      makeThreadFixture({ environmentId, id, worktreePath: id === threadId ? "/side" : "/root" }),
    );
  const receivesPreviewReveal = vi.fn(async () => true);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { desktopBridge: { receivesPreviewReveal } }),
  );
  state().openFile(parent, path);
  await expect(open()).resolves.toEqual({ relativePath: path });
  expect(receivesPreviewReveal).toHaveBeenCalledWith(scopedThreadKey(parent), expect.any(String));
  const active = () => selectActiveRightPanelSurface(state().byThreadKey, parent);
  const first = active();
  expect(first).toMatchObject({ relativePath: `/side/${path}` });
  state().activateSurface(parent, `file:${path}`);
  await open();
  expect(active()).toEqual(first);
  expect(selectThreadRightPanelState(state().byThreadKey, parent).surfaces).toHaveLength(2);
});

it("leaves the edited surface in place when departure is held for a save", async () => {
  state().openFile(ref, "pending.docx");
  const active = selected();
  const held: Array<() => void> = [];
  using _guard = {
    [Symbol.dispose]: registerActiveSurfaceDeparture({
      threadRef: ref,
      isCurrent: () => true,
      run: (target, resume) => {
        expect(target).toBe(`file:${path}`);
        held.push(resume);
        return false;
      },
    }),
  };
  await expect(open()).resolves.toEqual({});
  expect(held).toHaveLength(1);
  expect(selected()).toEqual(active);
  held[0]!();
  expect(selected()).toEqual(active);
});

it("does not report selection or mutate the background window when another window owns the thread", async () => {
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      desktopBridge: { receivesPreviewReveal: async () => false },
    }),
  );
  await expect(open()).resolves.toEqual({});
  expect(selected()).toBeNull();
});
