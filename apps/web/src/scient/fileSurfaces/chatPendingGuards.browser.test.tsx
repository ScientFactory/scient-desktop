import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import type { MarkdownPersistenceRegistryState } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import {
  useMarkdownPersistenceGuards,
  useMarkdownPersistenceNavigationGuards,
  useSelectedFilePending,
} from "../markdownEditor/persistence/useMarkdownPersistenceGuards";
import { usePendingSurfaceDeparture } from "./usePendingSurfaceDeparture";

function createRegistry() {
  let files: MarkdownPersistenceRegistryState[] = [];
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => files,
    flushTarget: vi.fn(async () => true),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(file: MarkdownPersistenceRegistryState) {
      files = [file];
      for (const listener of listeners) listener();
    },
  };
}

it("keeps chat still while a live document blocks close and global navigation", async () => {
  const registry = createRegistry();
  const workspace = { environmentId: EnvironmentId.make("one"), cwd: "/test" };
  const file = { ...workspace, relativePath: "paper.tex", pending: false, attention: false };
  const id = "file:paper.tex";
  registry.publish(file);
  const rendered = vi.fn();
  const attention = vi.fn();
  const close = vi.fn();
  const navigate = vi.fn();
  let depart!: ReturnType<typeof usePendingSurfaceDeparture>;
  let leave!: ReturnType<typeof usePendingSurfaceDeparture>;
  function Chat() {
    const surface = useMarkdownPersistenceGuards(
      {
        ...workspace,
        idKind: "surface",
        observePending: false,
        genericPendingIds: new Set(["file:other.txt"]),
        onAttention: attention,
      },
      registry,
    );
    const global = useMarkdownPersistenceNavigationGuards(
      {
        ...workspace,
        genericPendingByWorkspace: new Map(),
      },
      registry,
    );
    const localRun = usePendingSurfaceDeparture(
      surface.pendingSurfaceIds,
      surface.departureOptions,
    );
    const globalRun = usePendingSurfaceDeparture(global.pendingSurfaceIds, global.departureOptions);
    useLayoutEffect(() => {
      depart = localRun;
      leave = globalRun;
      rendered();
    });
    return <span>{surface.attentionSurfaceIds.has(id) ? "attention" : "ok"}</span>;
  }
  await using view = await render(<Chat />, { router: false });
  rendered.mockClear();
  await act(async () => registry.publish({ ...file, pending: true }));
  expect(rendered).not.toHaveBeenCalled();
  expect(depart([id], close)).toBe(false);
  expect(leave([projectFileOperationKey(file)], navigate)).toBe(false);
  expect(registry.flushTarget).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => registry.publish(file));
  expect(rendered).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledTimes(1);
  await act(async () => {
    registry.publish({ ...file, pending: true });
    expect(depart([id], close)).toBe(false);
    registry.publish({ ...file, pending: true, attention: true });
  });
  expect(attention).toHaveBeenCalledWith(id);
  expect(view.container.textContent).toContain("attention");
  await act(async () => registry.publish(file));
  expect(close).toHaveBeenCalledTimes(1);
});

it("shows pending and attention in the panel while close waits", async () => {
  const registry = createRegistry();
  const workspace = { environmentId: EnvironmentId.make("one"), cwd: "/test" };
  const file = { ...workspace, relativePath: "paper.tex", pending: false, attention: false };
  registry.publish(file);
  const close = vi.fn();
  const attention = vi.fn();
  let depart!: ReturnType<typeof usePendingSurfaceDeparture>;
  const commits = vi.fn();
  function Panel() {
    const selected = useSelectedFilePending(workspace, "file:paper.tex", registry);
    const paths = useMarkdownPersistenceGuards(
      {
        ...workspace,
        idKind: "path",
        genericPendingIds: new Set(),
        onAttention: attention,
      },
      registry,
    );
    const run = usePendingSurfaceDeparture(paths.pendingSurfaceIds, paths.departureOptions);
    useLayoutEffect(() => {
      depart = run;
      commits(
        selected,
        paths.pendingSurfaceIds.has(file.relativePath),
        paths.attentionSurfaceIds.size,
      );
    });
    return null;
  }
  await using view = await render(<Panel />, { router: false });
  await act(async () => registry.publish({ ...file, pending: true }));
  expect(commits).toHaveBeenLastCalledWith(true, true, 0);
  expect(depart([file.relativePath], close)).toBe(false);
  await act(async () => registry.publish({ ...file, pending: true, attention: true }));
  expect(attention).toHaveBeenCalledWith(file.relativePath);
  expect(commits).toHaveBeenLastCalledWith(true, true, 1);
  await act(async () => registry.publish(file));
  expect(commits).toHaveBeenLastCalledWith(false, false, 0);
  expect(close).not.toHaveBeenCalled();
  await view.unmount();
});
