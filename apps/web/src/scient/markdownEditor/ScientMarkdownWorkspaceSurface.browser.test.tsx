import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import { nativeShortcut } from "../../../test/nativeShortcut";

import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";

import { StrictMode, useEffect, useRef, useState } from "react";
import { userEvent } from "vitest/browser";
import { closeHistory, undo } from "prosemirror-history";

import { AllSelection, NodeSelection, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  reconcileMarkdown,
  type MarkdownReconciliation,
  type MarkdownSaveIntent,
  type MarkdownPersistenceReadResult,
} from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { resolveChatShortcutCommand } from "../../keybindings";
import type { MarkdownPersistenceLease } from "./persistence/markdownPersistenceRegistry";
import {
  coordinatorHistoryLeaseMembers,
  MarkdownPersistenceRegistry,
} from "./persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "./persistence/markdownDraftCheckpointTestkit";

import {
  ScientMarkdownWorkspaceSurface as ProductionScientMarkdownWorkspaceSurface,
  type ScientMarkdownWorkspaceSurfaceProps,
} from "./ScientMarkdownWorkspaceSurface";
import { ScientMarkdownEditorView } from "./prosemirror/view";
import { surfaceOwnsShortcut } from "../keyboard/ownership";
import { useActivePendingSurfaceDeparture } from "../fileSurfaces/usePendingSurfaceDeparture";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import {
  readBrowserClientSettings,
  writeBrowserClientSettings,
} from "../../clientPersistenceStorage";
import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
} from "../../hooks/useSettings";

type TestSurfaceProps = Omit<ScientMarkdownWorkspaceSurfaceProps, "persistence"> & {
  readonly source: string;
  readonly revision: string;
  readonly coordinator?: DocumentPersistenceCoordinator<MarkdownReconciliation>;
  readonly persist: (intent: MarkdownSaveIntent) => Promise<{ revision: string }>;
  readonly read?: () => Promise<MarkdownPersistenceReadResult>;
  readonly onPendingChange?: (pending: boolean) => void;
  readonly onDraftSourceChange?: (source: string) => void;
  readonly onSaveConfirmed?: (source: string, revision: string) => void;
  readonly onSaveFailure?: (error: unknown) => void;
  readonly onExternalConflict?: (snapshot: { source: string; revision: string }) => void;
};

// Cached render props deliberately do not reinitialize the actual persistence owner.
function ScientMarkdownWorkspaceSurface(props: TestSurfaceProps) {
  const bindings = useRef(props);
  useEffect(() => {
    bindings.current = props;
  }, [props]);
  const [coordinator] = useState(
    () =>
      props.coordinator ??
      new DocumentPersistenceCoordinator({
        reconcile: reconcileMarkdown,
        source: props.source,
        revision: props.revision,
        write: props.persist,
        read:
          props.read ?? (() => Promise.resolve({ source: props.source, revision: props.revision })),
        classifyFailure: (error) =>
          error === "conflict" ? "conflict" : error === "transient" ? "transient" : "terminal",
      }),
  );
  const persistence: MarkdownPersistenceLease = {
    target: {
      environmentId: EnvironmentId.make("fixture"),
      cwd: "/fixture",
      relativePath: "notes.md",
    },
    documentId: "fixture-document",
    owner: undefined,
    beginMove: () => null,
    getSnapshot: coordinator.getSnapshot,
    getPendingInput: () => null,
    getRenameIntent: () => null,
    canEditPendingInput: () => true,
    claimPendingInput: () => true,
    releasePendingInputClaim: () => {},
    retainPendingInput: () => true,
    subscribe: coordinator.subscribe,
    change: (source, version) => {
      const previous = coordinator.getSnapshot().draftSource;
      const accepted = coordinator.change(source, version);
      if (accepted && previous !== source) bindings.current.onDraftSourceChange?.(source);
      return accepted;
    },
    // Rendered's edits arrive as exact patches; the host hears of them as of any other change.
    applyEdit: (edit) => {
      const previous = coordinator.getSnapshot().draftSource;
      const outcome = coordinator.applyEdit(edit);
      const source = coordinator.getSnapshot().draftSource;
      if (outcome.accepted && previous !== source) bindings.current.onDraftSourceChange?.(source);
      return outcome;
    },
    ...coordinatorHistoryLeaseMembers(coordinator),
    noteFreshnessHint: (reason) => coordinator.noteFreshnessHint(reason),
    flushNow: () => coordinator.flushNow(),
    recreateMissingCurrent: () => coordinator.recreateMissingCurrent(),
    noteMutationFailure: (error, mutationId) => coordinator.noteMutationFailure(error, mutationId),
    resolveRetainedAttention: (recoveryId, currentRevision) =>
      coordinator.resolveRetainedAttention(recoveryId, currentRevision),
    reviewRetainedCurrent: (recoveryId) => coordinator.reviewRetainedCurrent(recoveryId),
    reviewUnchangedRefusal: (currentRevision) =>
      coordinator.reviewUnchangedRefusal(currentRevision),
    retry: () => coordinator.retry(),
    refresh: () => coordinator.refresh(),
    resolveWithLocal: (revision) => coordinator.resolveWithLocal(revision),
    resolveWithDisk: () => coordinator.resolveWithDisk(),
    resolveRestoredDraft: async () => false,
    restoreRecovery: () => coordinator.restoreRecovery(),
    holdForRename: () => coordinator.holdForRename(),
    registerExternalProjection: () => () => {},
    resumeExternalUpdates: () => coordinator.resumeExternalUpdates(),
    release: () => {},
  };
  useEffect(() => {
    let previous = coordinator.getSnapshot();
    bindings.current.onPendingChange?.(previous.pending);
    return coordinator.subscribe(() => {
      const current = coordinator.getSnapshot();
      if (current.pending !== previous.pending) bindings.current.onPendingChange?.(current.pending);
      if (current.baselineRevision !== previous.baselineRevision)
        bindings.current.onSaveConfirmed?.(current.baselineSource, current.baselineRevision);
      if (current.error !== null && current.error !== previous.error)
        bindings.current.onSaveFailure?.(current.error);
      if (current.conflict !== null && current.conflict !== previous.conflict)
        bindings.current.onExternalConflict?.({
          source: current.conflict.externalSource,
          revision: current.conflict.externalRevision,
        });
      previous = current;
    });
  }, [coordinator]);
  return <ProductionScientMarkdownWorkspaceSurface {...props} persistence={persistence} />;
}

describe("ScientMarkdownWorkspaceSurface", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    // Final-unmount retirement is a browser task, not a wall-clock wait.
    if (!vi.isFakeTimers()) _fixture.stack.use(_fixtureFakeTimers());
    try {
      while (_fixture.root0.length > 0) {
        const root = _fixture.root0.pop();
        if (root) await act(async () => await root.unmount());
      }
      await act(() => vi.advanceTimersByTimeAsync(0));
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      _clearOwnedDOM(_fixture);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  }

  async function mountPersistenceFixture(_fixture: _Fixture, props: TestSurfaceProps) {
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const changed = vi.spyOn(DocumentPersistenceCoordinator.prototype, "applyEdit");
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(async () => await root.rerender(<ScientMarkdownWorkspaceSurface {...props} />));
    const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (item) => item.view?.dom.isConnected,
    )!;
    await act(() => controller.replaceUserSource("My draft"));
    const coordinator = changed.mock
      .instances[0] as DocumentPersistenceCoordinator<MarkdownReconciliation>;
    return { root, controller, coordinator };
  }

  const linkInputs = () =>
    document.body.querySelectorAll<HTMLInputElement>('input[aria-label="Link destination"]');
  const linkPopupButton = (label: string) =>
    Array.from(
      document.body.querySelectorAll<HTMLButtonElement>("[data-slot='popover-popup'] button"),
    ).find((button) => button.textContent === label)!;
  /** Cmd/Ctrl+K at an empty selection inside the first paragraph, then the destination field. */
  async function openCaretLink(controller: ScientMarkdownEditorView) {
    const view = controller.view!;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    view.focus();
    await act(() => {
      view.dom.dispatchEvent(
        new KeyboardEvent(
          "keydown",
          nativeShortcut({
            key: "k",
            code: "KeyK",
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
          }),
        ),
      );
    });
    return await vi.waitFor(() => {
      expect(linkInputs()).toHaveLength(1);
      return linkInputs()[0]!;
    });
  }

  /** The formatting row's saved choice: a client setting, the desktop app's settings file. */
  const savedRowChoice = () => readBrowserClientSettings()?.formattingRowVisible ?? null;
  /** Starts from no saved client settings, as a fresh install does, and leaves none behind. */
  async function freshClientSettings(_fixture: _Fixture) {
    const clear = () => {
      __resetClientSettingsPersistenceForTests();
      localStorage.removeItem(SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey);
    };
    clear();
    _fixture.cleanup.defer(clear);
    await ensureClientSettingsHydrated();
  }

  it("keeps refused input visible and restores it from its file owner after a rich surface remount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = "# Result [@smith]\n\nTail\n";
    const write = vi.fn(async () => ({ revision: "r1" }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write,
        read: async () => ({ source, revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const target = {
      environmentId: EnvironmentId.make("pending-input"),
      cwd: "/synthetic",
      relativePath: "paper.md",
    };
    const firstLease = registry.acquire(target, {
      relativePath: "paper.md",
      contents: source,
      revision: "r0",
      byteLength: source.length,
      truncated: false,
    })!;
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(
      async () =>
        await root.rerender(
          <ProductionScientMarkdownWorkspaceSurface persistence={firstLease} ariaLabel="Paper" />,
        ),
    );
    const first = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).at(-1)!;
    let position = -1;
    first.view!.state.doc.descendants((node, from) => {
      if (node.type.name === "citation") position = from;
    });
    await act(() =>
      first.view!.dispatch(
        first.view!.state.tr.setNodeAttribute(position, "source", "@smith\n@jones"),
      ),
    );
    expect(host.textContent).toContain("Your input remains open here");
    expect(firstLease.getPendingInput()).not.toBeNull();
    expect(firstLease.getSnapshot().draftSource).toBe(source);
    expect(write).not.toHaveBeenCalled();
    const otherLease = registry.acquire(
      { ...target, cwd: "/another-synthetic-project" },
      {
        relativePath: "paper.md",
        contents: "Other project\n",
        revision: "other-r0",
        byteLength: 14,
        truncated: false,
      },
    )!;
    await act(
      async () =>
        await root.rerender(
          <ProductionScientMarkdownWorkspaceSurface
            persistence={otherLease}
            ariaLabel="Other paper"
          />,
        ),
    );
    const other = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).at(-1)!;
    expect(other.session.state.doc.textContent).toBe("Other project");
    expect(other.session.pendingWriteback).toBeNull();
    expect(host.textContent).not.toContain("Your input remains open here");
    expect(firstLease.getPendingInput()).not.toBeNull();
    otherLease.release();
    await act(async () => await root.rerender(null));
    firstLease.release();
    const secondLease = registry.acquire(target, null)!;
    await act(
      async () =>
        await root.rerender(
          <ProductionScientMarkdownWorkspaceSurface persistence={secondLease} ariaLabel="Paper" />,
        ),
    );
    const second = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).at(-1)!;
    expect(second.session.state.doc.nodeAt(position)?.attrs.source).toBe("@smith\n@jones");
    expect(host.textContent).toContain("Your input remains open here");
    await act(() => second.executeKeyboardCommand("markdown.undo"));
    expect(secondLease.getPendingInput()).toBeNull();
    expect(host.textContent).not.toContain("Your input remains open here");
    expect(secondLease.getSnapshot().draftSource).toBe(source);
    secondLease.release();
  });

  it("makes another rich lease read-only while pending input has an owner and transfers the latest input after release", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = "# Result [@smith]\n\nTail\n";
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write: async () => ({ revision: "r1" }),
        read: async () => ({ source, revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const target = {
      environmentId: EnvironmentId.make("pending-owner"),
      cwd: "/synthetic",
      relativePath: "paper.md",
    };
    const firstLease = registry.acquire(target, {
      relativePath: "paper.md",
      contents: source,
      revision: "r0",
      byteLength: source.length,
      truncated: false,
    })!;
    const secondLease = registry.acquire(target, null)!;
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const firstHost = document.createElement("div");
    const secondHost = document.createElement("div");
    document.body.append(_ownDOM(_fixture, firstHost), _ownDOM(_fixture, secondHost));
    const firstRoot = _fixture.stack.use(
      await _fixtureRender(null, { container: firstHost, router: false }),
    );
    const secondRoot = _fixture.stack.use(
      await _fixtureRender(null, { container: secondHost, router: false }),
    );
    _fixture.root0.push(firstRoot, secondRoot);
    await act(async () => {
      await firstRoot.rerender(
        <ProductionScientMarkdownWorkspaceSurface persistence={firstLease} ariaLabel="First" />,
      );
      await secondRoot.rerender(
        <ProductionScientMarkdownWorkspaceSurface persistence={secondLease} ariaLabel="Second" />,
      );
    });
    const controllers = mount.mock.instances as unknown as ScientMarkdownEditorView[];
    const first = controllers.find((item) => firstHost.contains(item.view?.dom ?? null))!;
    const second = controllers.find((item) => secondHost.contains(item.view?.dom ?? null))!;
    let position = -1;
    first.view!.state.doc.descendants((node, from) => {
      if (node.type.name === "citation") position = from;
    });
    await act(() => {
      first.view!.dispatch(
        first.view!.state.tr.setNodeAttribute(position, "source", "@smith\n@jones"),
      );
      expect(second.view!.editable).toBe(false);
    });
    expect(second.session.pendingWriteback).toBeNull();
    expect(secondHost.textContent).toContain("unfinished input in another open editor");
    expect(secondLease.retainPendingInput(null)).toBe(false);
    expect(second.executeKeyboardCommand("markdown.undo")).toBe(false);
    await act(() =>
      first.view!.dispatch(
        first.view!.state.tr.setNodeAttribute(position, "source", "@smith\n@latest"),
      ),
    );
    await act(async () => await firstRoot.rerender(null));
    await act(() => firstLease.release());
    expect(second.view!.editable).toBe(true);
    expect(second.session.state.doc.nodeAt(position)?.attrs.source).toBe("@smith\n@latest");
    expect(secondHost.textContent).not.toContain("unfinished input in another open editor");
    expect(secondHost.textContent).toContain("Your input remains open here");
    expect(secondLease.getSnapshot().draftSource).toBe(source);
    secondLease.release();
  });

  it("restores a stale rich projection instead of replacing another view's newer edit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const persist = vi.fn(async () => ({ revision: "r1" }));
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "Original",
      revision: "r0",
      write: persist,
      read: async () => ({ source: "Original", revision: "r0" }),
      classifyFailure: () => "terminal",
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(
      async () =>
        await root.rerender(
          <>
            <ScientMarkdownWorkspaceSurface
              source="Original"
              revision="r0"
              ariaLabel="First view"
              persist={persist}
              coordinator={coordinator}
            />
            <ScientMarkdownWorkspaceSurface
              source="Original"
              revision="r0"
              ariaLabel="Second view"
              persist={persist}
              coordinator={coordinator}
            />
          </>,
        ),
    );
    const controllers = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).filter(
      (item) => item.view?.dom.isConnected,
    );
    expect(controllers).toHaveLength(2);
    await act(() => {
      const first = controllers[0]!.view!;
      const second = controllers[1]!.view!;
      first.dispatch(first.state.tr.insertText("A", 1));
      // The second view has not yet consumed React's projection update.
      second.dispatch(second.state.tr.insertText("B", 1));
    });
    expect(coordinator.getSnapshot().draftSource).toBe("AOriginal");
    expect(controllers.map((controller) => controller.view!.state.doc.textContent)).toEqual([
      "AOriginal",
      "AOriginal",
    ]);
    await act(() => coordinator.flushNow());
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineSource: "AOriginal",
      baselineRevision: "r1",
      pending: false,
    });
  });

  it("uses current host bindings and waits for saving before following a wiki link", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const opened = vi.fn();
    const synchronize = vi.spyOn(DocumentPersistenceCoordinator.prototype, "applyEdit");
    let resolveSave!: (value: { revision: string }) => void;
    const saved = new Promise<{ revision: string }>((resolve) => {
      resolveSave = resolve;
    });
    const persist = vi.fn(() => saved);
    function Harness({ target }: { target: string }) {
      const [pending, setPending] = useState(false);
      const depart = useActivePendingSurfaceDeparture({
        activeSurfaceId: "notes",
        pendingSurfaceIds: new Set(pending ? ["notes"] : []),
      });
      return (
        <ScientMarkdownWorkspaceSurface
          source="Hello [[other]]."
          revision="r0"
          ariaLabel="Navigation"
          persist={persist}
          onPendingChange={setPending}
          onSaveConfirmed={() => {}}
          onSaveFailure={() => {}}
          onExternalConflict={() => {}}
          onOpenWikiLink={() => depart("other", () => opened(target))}
        />
      );
    }
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(async () => await root.rerender(<Harness target="old" />));
    const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (item) => item.view?.dom.isConnected,
    )!;
    await act(async () => {
      controller.view!.dispatch(controller.view!.state.tr.insertText("!", 2));
      await root.rerender(<Harness target="current" />);
    });
    await act(() =>
      host
        .querySelector("[data-scient-markdown-wiki-link]")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })),
    );
    expect(opened).not.toHaveBeenCalled();
    expect(controller.view?.dom.isConnected).toBe(true);
    await act(async () => {
      const queue = synchronize.mock
        .instances[0] as DocumentPersistenceCoordinator<MarkdownReconciliation>;
      const flushed = queue.flushNow();
      resolveSave({ revision: "r1" });
      await flushed;
    });
    expect(opened).toHaveBeenCalledExactlyOnceWith("current");
  });

  it("ignores cached publication props while an immutable save is in flight", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolve!: (value: { revision: string }) => void;
    const first = new Promise<{ revision: string }>((complete) => {
      resolve = complete;
    });
    const persist = vi.fn(async () => ({ revision: "r2" })).mockImplementationOnce(() => first);
    const props = { source: "Original", revision: "r0", ariaLabel: "Cache race", persist };
    const { root, controller, coordinator } = await mountPersistenceFixture(_fixture, props);
    let flushing!: Promise<boolean>;
    await act(() => {
      flushing = coordinator.flushNow();
      controller.replaceUserSource("Latest edit");
    });
    await act(
      async () =>
        await root.rerender(
          <ScientMarkdownWorkspaceSurface {...props} source="My draft" revision="r1" />,
        ),
    );
    expect(persist).toHaveBeenCalledOnce();
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineRevision: "r0",
      draftSource: "Latest edit",
      inFlight: true,
      conflict: null,
    });
    await act(async () => {
      resolve({ revision: "r1" });
      await flushing;
    });
    expect(controller.view!.state.doc.textContent).toBe("Latest edit");
    expect(coordinator.getSnapshot()).toMatchObject({
      pending: false,
      baselineSource: "Latest edit",
      baselineRevision: "r2",
    });
  });

  it("serializes rapid real shortcuts without losing CRLF or Unicode content", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.stack.use(_fixtureFakeTimers());
    const source = "שלום 🌍\r\n";
    let resolveFirst!: (value: { readonly revision: string }) => void;
    const firstPersist = new Promise<{ readonly revision: string }>((resolve) => {
      resolveFirst = resolve;
    });
    const persist = vi
      .fn()
      .mockImplementationOnce(() => firstPersist)
      .mockResolvedValueOnce({ revision: "r2" });
    const onPendingChange = vi.fn();
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const synchronize = vi.spyOn(DocumentPersistenceCoordinator.prototype, "applyEdit");
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);

    try {
      await act(
        async () =>
          await root.rerender(
            <ScientMarkdownWorkspaceSurface
              source={source}
              revision="r0"
              ariaLabel="Shortcut save stress"
              persist={persist}
              onPendingChange={onPendingChange}
              onSaveConfirmed={vi.fn()}
              onSaveFailure={vi.fn()}
              onExternalConflict={vi.fn()}
            />,
          ),
      );
      const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
        (candidate) => candidate.view?.dom.isConnected,
      )!;
      const view = controller.view!;
      const shortcut = (key: string, code: string, shiftKey = false) => {
        const event = new KeyboardEvent(
          "keydown",
          nativeShortcut({
            key,
            code,
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            shiftKey,
          }),
        );
        view.dom.dispatchEvent(event);
        expect(event.defaultPrevented, `${code} must be owned by the editor`).toBe(true);
      };
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 8)));

      await act(() => {
        shortcut("b", "KeyB");
        shortcut("i", "KeyI");
        shortcut("z", "KeyZ");
        expect(controller.session.session.draftSource).toBe("**שלום 🌍**\r\n");
        shortcut("z", "KeyZ");
      });
      expect(controller.session.session.draftSource).toBe(source);
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(persist).not.toHaveBeenCalled();
      expect(onPendingChange).toHaveBeenLastCalledWith(false);

      await act(() => shortcut("b", "KeyB"));
      const queue = synchronize.mock
        .instances[0] as DocumentPersistenceCoordinator<MarkdownReconciliation>;
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(queue.getSnapshot()).toMatchObject({
        baselineSource: source,
        publicationSource: "**שלום 🌍**\r\n",
        inFlight: true,
        pending: true,
      });

      await act(() => shortcut("i", "KeyI"));
      expect(queue.getSnapshot().publicationSource).toBe("**שלום 🌍**\r\n");
      await act(async () => {
        const flushed = queue.flushNow();
        resolveFirst({ revision: "r1" });
        await flushed;
      });

      expect(controller.session.session.draftSource).toBe("***שלום 🌍***\r\n");
      expect(controller.session.session.draftSource).not.toMatch(/(^|[^\r])\n/);
      expect(queue.getSnapshot()).toMatchObject({
        baselineSource: "***שלום 🌍***\r\n",
        baselineRevision: "r2",
        pending: false,
      });
      expect(onPendingChange).toHaveBeenLastCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("projects a conflict only after an ordered read verifies divergent disk bytes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const persist = vi.fn().mockRejectedValue("conflict");
    const read = vi.fn(async () => ({ source: "External edit", revision: "r1" }));
    const { controller, coordinator } = await mountPersistenceFixture(_fixture, {
      source: "Original",
      revision: "r0",
      ariaLabel: "Conflict",
      persist,
      read,
    });
    await act(() => coordinator.flushNow());
    expect(read).toHaveBeenCalledOnce();
    expect(controller.session.session).toMatchObject({
      draftSource: "My draft",
      conflict: { externalSource: "External edit", externalRevision: "r1" },
    });
    expect(await coordinator.flushNow()).toBe(false);
    expect(persist).toHaveBeenCalledOnce();
  });

  it("retains a discarded local draft when explicitly accepting the disk version", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const persist = vi.fn().mockRejectedValue("conflict");
    const read = vi.fn(async () => ({ source: "External", revision: "r1" }));
    const { controller, coordinator } = await mountPersistenceFixture(_fixture, {
      source: "Original",
      revision: "r0",
      ariaLabel: "Discard",
      persist,
      read,
    });
    await act(() => coordinator.flushNow());
    await act(() => coordinator.resolveWithDisk());
    expect(controller.view!.state.doc.textContent).toBe("External");
    expect(coordinator.getSnapshot()).toMatchObject({ recoverySource: "My draft", pending: false });
    await act(() => coordinator.restoreRecovery());
    expect(controller.view!.state.doc.textContent).toBe("My draft");
  });

  it("edits an existing wiki link through the shared picker and commits only a chosen target", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.stack.use(_fixtureFakeTimers());
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const onDraftSourceChange = vi.fn();
    const onWikiLinkSelected = vi.fn();
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);

    await act(
      async () =>
        await root.rerender(
          <ScientMarkdownWorkspaceSurface
            source={"See [[Methods/Protocol#setup|protocol]] and text.\n"}
            revision="r0"
            ariaLabel="Existing wiki link fixture"
            persist={vi.fn(async () => ({ revision: "r1" }))}
            onPendingChange={vi.fn()}
            onDraftSourceChange={onDraftSourceChange}
            onSaveConfirmed={vi.fn()}
            onSaveFailure={vi.fn()}
            onExternalConflict={vi.fn()}
            wikiLinkCandidates={[
              { path: "Methods/Protocol.md", target: "Methods/Protocol" },
              { path: "Notes/Background.md", target: "Notes/Background" },
            ]}
            onWikiLinkSelected={onWikiLinkSelected}
          />,
        ),
    );
    const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (candidate) => candidate.view?.dom.isConnected,
    )!;
    const view = controller.view!;
    let wikiPosition = -1;
    let wikiNode = view.state.doc;
    view.state.doc.descendants((node, position) => {
      if (node.type.name !== "wiki_link") return;
      wikiPosition = position;
      wikiNode = node;
    });

    await act(() => {
      expect(
        view.someProp("handleDoubleClickOn", (handler) =>
          handler(
            view,
            wikiPosition,
            wikiNode,
            wikiPosition,
            new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 }),
            true,
          ),
        ),
      ).toBe(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));

    const popup = document.body.querySelector<HTMLElement>("[data-slot='popover-popup']");
    const search = popup?.querySelector<HTMLInputElement>("[aria-label='Search Markdown files']");
    expect(popup?.textContent).toContain("Edit wiki link");
    expect(search?.value).toBe("Protocol");
    expect(search?.selectionStart).toBe(0);
    expect(search?.selectionEnd).toBe("Protocol".length);
    expect(view.dom.querySelector("input")).toBeNull();
    expect(onDraftSourceChange).not.toHaveBeenCalled();

    const protocol = Array.from(
      popup?.querySelectorAll<HTMLButtonElement>("[role='option']") ?? [],
    ).find((option) => option.textContent?.includes("Methods/Protocol.md"));
    await act(() => protocol?.click());
    expect(controller.session.session.draftSource).toBe(
      "See [[Methods/Protocol#setup|protocol]] and text.\n",
    );
    expect(onDraftSourceChange).not.toHaveBeenCalled();
    expect(onWikiLinkSelected).toHaveBeenCalledExactlyOnceWith("Methods/Protocol.md");

    await act(() => {
      expect(
        view.someProp("handleDoubleClickOn", (handler) =>
          handler(
            view,
            wikiPosition,
            wikiNode,
            wikiPosition,
            new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 }),
            true,
          ),
        ),
      ).toBe(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    const reopenedPopup = document.body.querySelector<HTMLElement>("[data-slot='popover-popup']");
    const reopenedSearch = reopenedPopup?.querySelector<HTMLInputElement>(
      "[aria-label='Search Markdown files']",
    );

    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        reopenedSearch,
        "Background",
      );
      reopenedSearch?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(reopenedPopup?.textContent).toContain("Notes/Background.md");
    expect(controller.session.session.draftSource).toBe(
      "See [[Methods/Protocol#setup|protocol]] and text.\n",
    );
    expect(onDraftSourceChange).not.toHaveBeenCalled();

    const background = Array.from(
      reopenedPopup?.querySelectorAll<HTMLButtonElement>("[role='option']") ?? [],
    ).find((option) => option.textContent?.includes("Notes/Background.md"));
    await act(() => background?.click());
    expect(controller.session.session.draftSource).toBe(
      "See [[Notes/Background|protocol]] and text.\n",
    );
    expect(onDraftSourceChange).toHaveBeenCalledOnce();
    expect(onWikiLinkSelected).toHaveBeenNthCalledWith(2, "Notes/Background.md");
    expect(document.body.querySelector("[aria-label='Search Markdown files']")).toBeNull();

    wikiPosition = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name !== "wiki_link") return;
      wikiPosition = position;
      wikiNode = node;
    });
    await act(() => {
      view.someProp("handleDoubleClickOn", (handler) =>
        handler(
          view,
          wikiPosition,
          wikiNode,
          wikiPosition,
          new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 }),
          true,
        ),
      );
    });
    const remove = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Remove link"),
    );
    await act(() => remove?.click());
    expect(controller.session.session.draftSource).toBe("See protocol and text.\n");
    expect(onDraftSourceChange).toHaveBeenCalledTimes(2);
  });

  it("recovers a lost response only through its retained receipt and preserves disconnected newer edits", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.stack.use(_fixtureFakeTimers());
    let disk = { source: "Original", revision: "r0" };
    const receipts = new Map<string, { intent: MarkdownSaveIntent; revision: string }>();
    const replayStarted = Promise.withResolvers<MarkdownSaveIntent>();
    const replayAcknowledgement = Promise.withResolvers<void>();
    let loseAcknowledgement = true;
    const persist = async (intent: MarkdownSaveIntent) => {
      const receipt = receipts.get(intent.mutationId);
      if (receipt) {
        if (
          receipt.intent.source !== intent.source ||
          receipt.intent.expectedRevision !== intent.expectedRevision ||
          receipt.intent.editVersion !== intent.editVersion ||
          receipt.intent.createOnly !== intent.createOnly
        )
          throw "collision";
        replayStarted.resolve(intent);
        await replayAcknowledgement.promise;
        return { revision: receipt.revision };
      }
      if (intent.expectedRevision !== disk.revision) throw "conflict";
      disk = { source: intent.source, revision: `r${receipts.size + 1}` };
      receipts.set(intent.mutationId, { intent: { ...intent }, revision: disk.revision });
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        throw "transient";
      }
      return { revision: disk.revision };
    };
    const onSaveConfirmed = vi.fn();
    const { controller, coordinator } = await mountPersistenceFixture(_fixture, {
      source: "Original",
      revision: "r0",
      ariaLabel: "Lost receipt",
      persist,
      read: async () => disk,
      onSaveConfirmed,
    });
    let flushed!: Promise<boolean>;
    await act(() => {
      flushed = coordinator.flushNow();
    });
    await act(() => vi.advanceTimersByTimeAsync(250));
    const intent = await replayStarted.promise;
    expect(disk).toEqual({ source: "My draft", revision: "r1" });
    expect(onSaveConfirmed).not.toHaveBeenCalled();
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineSource: "Original",
      publicationIntent: intent,
      pending: true,
    });
    await act(async () => {
      controller.replaceUserSource("Newer edit");
      coordinator.setConnected(false);
      replayAcknowledgement.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(await flushed).toBe(false);
    expect(await coordinator.flushNow()).toBe(false);
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineSource: "My draft",
      baselineRevision: "r1",
      draftSource: "Newer edit",
      publicationIntent: null,
      pending: true,
    });
    expect(controller.view!.state.doc.textContent).toBe("Newer edit");
    expect(onSaveConfirmed).toHaveBeenCalledExactlyOnceWith("My draft", "r1");
    await expect(persist({ ...intent, source: "Newer edit" })).rejects.toBe("collision");
    await act(async () => {
      coordinator.setConnected(true);
      expect(await coordinator.flushNow()).toBe(true);
    });
    expect(disk).toEqual({ source: "Newer edit", revision: "r2" });
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineSource: "Newer edit",
      baselineRevision: "r2",
      pending: false,
    });
    expect(onSaveConfirmed).toHaveBeenLastCalledWith("Newer edit", "r2");
  });

  it("opens the formatting row only when asked, and keeps that choice for every document", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await freshClientSettings(_fixture);

    // The fixture types into the document before returning.
    const { controller } = await mountPersistenceFixture(_fixture, {
      source: "# Results\n",
      revision: "r0",
      ariaLabel: "Results",
      persist: async () => ({ revision: "r1" }),
    });
    const rows = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[role='toolbar'][aria-label='Document actions']"),
      );
    const shown = (row: HTMLElement) => row.querySelector("[data-dock-group]") !== null;
    const toggle = (row: HTMLElement, label: string) =>
      row.querySelector<HTMLButtonElement>(`[aria-label='${label}']`)!;
    const [first] = rows();
    expect(shown(first!)).toBe(false);

    // A caret link opened from the keyboard and cancelled leaves the row as it was.
    await openCaretLink(controller);
    await act(() => linkPopupButton("Cancel").click());
    await vi.waitFor(() => expect(linkInputs()).toHaveLength(0));
    expect(shown(first!)).toBe(false);
    expect(toggle(first!, "Show formatting tools")).not.toBeNull();

    await act(() => toggle(first!, "Show formatting tools").click());
    expect(shown(first!)).toBe(true);
    // Saved with the client settings, which the desktop app writes to disk at once, so a quit
    // right after the click keeps it.
    await vi.waitFor(() => expect(savedRowChoice()).toBe(true));

    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const second = _fixture.stack.use(
      await _fixtureRender(null, { container: host, router: false }),
    );
    _fixture.root0.push(second);
    await act(
      async () =>
        await second.rerender(
          <ScientMarkdownWorkspaceSurface
            source={"Another\n"}
            revision="r0"
            ariaLabel="Another"
            persist={async () => ({ revision: "r1" })}
          />,
        ),
    );
    const secondRow = rows().find((row) => host.contains(row))!;
    expect(shown(secondRow)).toBe(true);

    await act(() => toggle(secondRow, "Hide formatting tools").click());
    expect(rows().map(shown)).toEqual([false, false]);
    await vi.waitFor(() => expect(savedRowChoice()).toBe(false));

    // After a restart, a document opens with the saved choice.
    writeBrowserClientSettings({ ...readBrowserClientSettings()!, formattingRowVisible: true });
    __resetClientSettingsPersistenceForTests();
    await ensureClientSettingsHydrated();
    const third = document.createElement("div");
    document.body.append(_ownDOM(_fixture, third));
    const reopened = _fixture.stack.use(
      await _fixtureRender(null, { container: third, router: false }),
    );
    _fixture.root0.push(reopened);
    await act(
      async () =>
        await reopened.rerender(
          <ScientMarkdownWorkspaceSurface
            source={"Reopened\n"}
            revision="r0"
            ariaLabel="Reopened"
            persist={async () => ({ revision: "r1" })}
          />,
        ),
    );
    expect(shown(rows().find((row) => third.contains(row))!)).toBe(true);
  });

  it("opens keyboard link and math tools from a hidden row at any width and never holds it open", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await freshClientSettings(_fixture);

    const { controller } = await mountPersistenceFixture(_fixture, {
      source: "Notes\n",
      revision: "r0",
      ariaLabel: "Notes",
      persist: async () => ({ revision: "r1" }),
    });
    const row = document.querySelector<HTMLElement>(
      "[role='toolbar'][aria-label='Document actions']",
    )!;
    let host = row;
    while (host.parentElement !== document.body) host = host.parentElement!;
    const shown = () => row.querySelector("[data-dock-group]") !== null;
    const toggle = (label: string) =>
      row.querySelector<HTMLButtonElement>(`[aria-label='${label}']`);
    const palette = () => document.body.querySelector("[aria-label='Math and symbols']");

    for (const width of [800, 320]) {
      host.style.width = `${width}px`;

      await openCaretLink(controller);
      expect(shown()).toBe(false);
      await act(() => linkPopupButton("Cancel").click());
      await vi.waitFor(() => expect(linkInputs()).toHaveLength(0));
      expect(shown()).toBe(false);

      const target = `https://example.com/${width}`;
      const input = await openCaretLink(controller);
      await act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          target,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(() => linkPopupButton("Apply").click());
      await vi.waitFor(() => expect(linkInputs()).toHaveLength(0));
      // The caret link applies to what is typed next.
      await act(() => controller.view!.dispatch(controller.view!.state.tr.insertText("here")));
      expect(controller.session.session.draftSource).toContain(`[here](${target})`);
      expect(shown()).toBe(false);

      await act(() => controller.mathInput.execute("math.palette"));
      await vi.waitFor(() => expect(palette()).not.toBeNull());
      expect(shown()).toBe(false);
      await act(() =>
        document.body
          .querySelector<HTMLButtonElement>("[aria-label='Close math palette']")!
          .click(),
      );
      await vi.waitFor(() => expect(palette()).toBeNull());
      expect(shown()).toBe(false);

      await act(() => toggle("Show formatting tools")!.click());
      expect(shown()).toBe(true);
      // At 320 px Insert, where the link editor used to open from, is in More.
      await vi.waitFor(() =>
        expect(row.querySelector("[data-dock-group='insert']") === null).toBe(width === 320),
      );
      await act(() => toggle("Hide formatting tools")!.click());
      expect(shown()).toBe(false);
      await vi.waitFor(() => expect(savedRowChoice()).toBe(false));
    }

    // A refused storage write still shows and hides the row for this session.
    const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(() => toggle("Show formatting tools")!.click());
    expect(shown()).toBe(true);
    await act(() => toggle("Hide formatting tools")!.click());
    expect(shown()).toBe(false);
    await act(() => toggle("Show formatting tools")!.click());
    expect(shown()).toBe(true);
    refused.mockRestore();
    // Once storage works again, the saved choice and other windows' changes govern the row.
    await act(() => toggle("Hide formatting tools")!.click());
    await vi.waitFor(() => expect(savedRowChoice()).toBe(false));
    await act(() => {
      writeBrowserClientSettings({ ...readBrowserClientSettings()!, formattingRowVisible: true });
      window.dispatchEvent(
        new StorageEvent("storage", { key: SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey }),
      );
    });
    await vi.waitFor(() => expect(shown()).toBe(true));
  });

  // Another window showing and then hiding the row revived a maths palette whose text an undo
  // had restored, and Enter replaced that text. The palette stays inert until it closes.
  it("keeps a lost maths palette inert while another window shows and hides the row", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await freshClientSettings(_fixture);

    const { controller, coordinator } = await mountPersistenceFixture(_fixture, {
      source: "Notes\n",
      revision: "r0",
      ariaLabel: "Notes",
      persist: async () => ({ revision: "r1" }),
    });
    const row = document.querySelector<HTMLElement>(
      "[role='toolbar'][aria-label='Document actions']",
    )!;
    let host = row;
    while (host.parentElement !== document.body) host = host.parentElement!;
    host.style.width = "800px";
    const setRow = (formattingRowVisible: boolean) =>
      act(() => {
        writeBrowserClientSettings({ ...readBrowserClientSettings()!, formattingRowVisible });
        window.dispatchEvent(
          new StorageEvent("storage", { key: SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey }),
        );
      });
    const math = () => row.querySelector("[data-dock-group='math']");
    const field = "input[aria-label='Find a math symbol or command']";
    const draft = () => controller.session.session.draftSource.trimEnd();
    await act(() => controller.replaceUserSource("Take one tablet."));
    const view = controller.view!;
    const at = view.state.doc.textContent.indexOf("one ") + 1;
    await act(() => view.dispatch(closeHistory(view.state.tr).delete(at, at + 4)));
    await act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
      view.focus();
    });
    expect(math()).toBeNull();
    await act(() => controller.mathInput.execute("math.palette"));
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(field)));
    await userEvent.keyboard("alpha");
    await act(() => undo(view.state, view.dispatch));
    expect(draft()).toBe("Take one tablet.");

    for (const visible of [true, false]) {
      await setRow(visible);
      await vi.waitFor(() => expect(math() !== null).toBe(visible));
      await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(field)));
      await userEvent.keyboard("{Enter}");
      expect(draft()).toBe("Take one tablet.");
    }
    expect(coordinator.getSnapshot().draftSource.trimEnd()).toBe("Take one tablet.");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector(field)).toBeNull());
  });

  it("destroys its editor without disposing the shared persistence owner on unmount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.stack.use(_fixtureFakeTimers());
    const { root, controller, coordinator } = await mountPersistenceFixture(_fixture, {
      source: "# Results\n",
      revision: "r0",
      ariaLabel: "Results",
      persist: async () => ({ revision: "r1" }),
    });
    const view = controller.view!;
    expect(view.dom.isConnected).toBe(true);
    await act(async () => await root.rerender(null));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(view.isDestroyed).toBe(true);
    expect(controller.view).toBeNull();
    expect(coordinator.getSnapshot()).toMatchObject({ draftSource: "My draft", pending: true });
    expect(await coordinator.flushNow()).toBe(true);
    expect(coordinator.getSnapshot()).toMatchObject({
      baselineSource: "My draft",
      baselineRevision: "r1",
      pending: false,
    });
  });

  it("keeps its persistence owner and editor alive through React Strict Mode effect rehearsal", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.stack.use(_fixtureFakeTimers());
    const persist = async () => ({ revision: "r1" });
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "# Results\n",
      revision: "r0",
      write: persist,
      read: async () => ({ source: "# Results\n", revision: "r0" }),
      classifyFailure: () => "terminal",
    });
    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const onPendingChange = vi.fn();
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(
      async () =>
        await root.rerender(
          <StrictMode>
            <ScientMarkdownWorkspaceSurface
              source="# Results\n"
              revision="r0"
              ariaLabel="Results"
              coordinator={coordinator}
              persist={persist}
              onPendingChange={onPendingChange}
            />
          </StrictMode>,
        ),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(host.querySelectorAll(".ProseMirror")).toHaveLength(1);
    const activeController = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
      (controller) => controller.view?.dom.isConnected,
    )!;
    const view = activeController.view!;
    await act(() => view.dispatch(view.state.tr.insertText("Edited", 1)));
    const draft = coordinator.getSnapshot().draftSource;
    expect(draft).toContain("Edited");
    expect(view.isDestroyed).toBe(false);
    expect(onPendingChange).toHaveBeenCalledWith(true);
    await act(async () => await root.rerender(null));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(view.isDestroyed).toBe(true);
    expect(host.querySelector(".ProseMirror")).toBeNull();
    expect(coordinator.getSnapshot()).toMatchObject({ draftSource: draft, pending: true });
    expect(await coordinator.flushNow()).toBe(true);
    expect(coordinator.getSnapshot()).toMatchObject({ baselineSource: draft, pending: false });
  });

  it("owns editor shortcuts without leaking them to app shortcuts or nested source fields", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
    const host = document.createElement("div");
    const outside = document.createElement("button");
    document.body.append(_ownDOM(_fixture, host), _ownDOM(_fixture, outside));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    const sidebarToggle = vi.fn();
    const commandPaletteToggle = vi.fn();
    const chatFind = vi.fn();
    const findCapture: Array<{
      defaultPrevented: boolean;
      command: ReturnType<typeof resolveChatShortcutCommand>;
    }> = [];
    const onChatFindShortcut = (event: KeyboardEvent) => {
      // Mirror ChatView's capture-phase resolver: surface ownership must exclude
      // the app action before the document's bubbling handler prevents default.
      const command = resolveChatShortcutCommand(event, DEFAULT_RESOLVED_KEYBINDINGS, [], {
        platform: navigator.platform,
      });
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "f") {
        findCapture.push({ defaultPrevented: event.defaultPrevented, command });
      }
      if (command === "chat.find") {
        event.preventDefault();
        event.stopPropagation();
        chatFind();
      }
    };
    const onSidebarShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLocaleLowerCase() !== "b") return;
      if (surfaceOwnsShortcut(event)) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]:not([data-document-shortcut-host])")
      ) {
        return;
      }
      sidebarToggle();
    };
    const onPaletteShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "k")
        commandPaletteToggle();
    };
    window.addEventListener("keydown", onSidebarShortcut, true);
    window.addEventListener("keydown", onPaletteShortcut);
    window.addEventListener("keydown", onChatFindShortcut, true);

    try {
      await act(
        async () =>
          await root.rerender(
            <ScientMarkdownWorkspaceSurface
              source={"Text\n\n$$\nx + y\n$$\n\n```ts\nconst value = 1;\n```\n"}
              revision="r0"
              ariaLabel="Shortcut scope"
              persist={vi.fn(async () => ({ revision: "r1" }))}
              onPendingChange={vi.fn()}
              onSaveConfirmed={vi.fn()}
              onSaveFailure={vi.fn()}
              onExternalConflict={vi.fn()}
            />,
          ),
      );
      const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
        (candidate) => candidate.view?.dom.isConnected,
      )!;
      const view = controller.view!;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));

      const chrome = host.querySelector<HTMLButtonElement>("[aria-label='Show formatting tools']")!;
      chrome.focus();
      const chromeShortcut = (key: string, code: string) => {
        const event = new KeyboardEvent(
          "keydown",
          nativeShortcut({
            key,
            code,
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
          }),
        );
        chrome.dispatchEvent(event);
        expect(event.defaultPrevented, `${code} must be delegated from editor chrome`).toBe(true);
      };
      await act(() => chromeShortcut("a", "KeyA"));
      expect(view.state.selection).toBeInstanceOf(AllSelection);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));
      await act(() => chromeShortcut("b", "KeyB"));
      expect(controller.session.session.draftSource).toContain("**Text**");
      await act(() => chromeShortcut("z", "KeyZ"));
      expect(controller.session.session.draftSource).not.toContain("**Text**");
      await act(() => chromeShortcut("y", "KeyY"));
      expect(controller.session.session.draftSource).toContain("**Text**");
      await act(() => chromeShortcut("z", "KeyZ"));
      expect(controller.session.session.draftSource).not.toContain("**Text**");
      expect(sidebarToggle).not.toHaveBeenCalled();
      await act(() => chromeShortcut("f", "KeyF"));
      await vi.waitFor(() => expect(host.querySelector("[aria-label='Find text']")).not.toBeNull());
      expect(chatFind).not.toHaveBeenCalled();
      expect(findCapture).toEqual([{ defaultPrevented: false, command: null }]);
      await act(() => controller.closeFind());

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));
      chrome.focus();
      await act(() => chromeShortcut("k", "KeyK"));
      const chromeLinkInput = await vi.waitFor(() => {
        const inputs = document.body.querySelectorAll<HTMLInputElement>(
          'input[aria-label="Link destination"]',
        );
        expect(inputs).toHaveLength(1);
        return inputs[0]!;
      });
      await expect.poll(() => document.activeElement).toBe(chromeLinkInput);
      expect(commandPaletteToggle).not.toHaveBeenCalled();
      const chromeLinkCancel = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>("[data-slot='popover-popup'] button"),
      ).find((button) => button.textContent === "Cancel")!;
      await act(() => chromeLinkCancel.click());
      await vi.waitFor(() => expect(document.activeElement).toBe(view.dom));

      await act(() => {
        view.dom.dispatchEvent(
          new KeyboardEvent(
            "keydown",
            nativeShortcut({
              key: "b",
              code: "KeyB",
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
            }),
          ),
        );
      });
      expect(sidebarToggle).not.toHaveBeenCalled();
      expect(controller.session.session.draftSource).toContain("**Text**");

      await act(() => {
        view.dom.dispatchEvent(
          new KeyboardEvent(
            "keydown",
            nativeShortcut({
              key: "k",
              code: "KeyK",
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
            }),
          ),
        );
      });
      const linkInput = await vi.waitFor(() => {
        const inputs = document.body.querySelectorAll<HTMLInputElement>(
          'input[aria-label="Link destination"]',
        );
        expect(inputs).toHaveLength(1);
        return inputs[0]!;
      });
      await expect.poll(() => document.activeElement).toBe(linkInput);
      expect(commandPaletteToggle).not.toHaveBeenCalled();

      const nestedLinkShortcut = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "k",
          code: "KeyK",
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      );
      await act(() => linkInput.dispatchEvent(nestedLinkShortcut));
      expect(nestedLinkShortcut.defaultPrevented).toBe(true);
      expect(commandPaletteToggle).not.toHaveBeenCalled();
      expect(document.body.querySelectorAll('input[aria-label="Link destination"]')).toHaveLength(
        1,
      );

      const cancel = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>("[data-slot='popover-popup'] button"),
      ).find((button) => button.textContent === "Cancel")!;
      await act(() => cancel.click());
      await vi.waitFor(() => expect(document.activeElement).toBe(view.dom));

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
      await act(() => {
        view.dom.dispatchEvent(
          new KeyboardEvent(
            "keydown",
            nativeShortcut({
              key: "k",
              code: "KeyK",
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
            }),
          ),
        );
      });
      const caretLinkInput = await vi.waitFor(() => {
        expect(host.querySelector("[aria-label='Show formatting tools']")).not.toBeNull();
        const inputs = document.body.querySelectorAll<HTMLInputElement>(
          'input[aria-label="Link destination"]',
        );
        expect(inputs).toHaveLength(1);
        return inputs[0]!;
      });
      await expect.poll(() => document.activeElement).toBe(caretLinkInput);
      const caretCancel = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>("[data-slot='popover-popup'] button"),
      ).find((button) => button.textContent === "Cancel")!;
      await act(() => caretCancel.click());
      await vi.waitFor(() => expect(document.activeElement).toBe(view.dom));
      expect(commandPaletteToggle).not.toHaveBeenCalled();

      let mathPosition = -1;
      view.state.doc.descendants((node, position) => {
        if (node.type.name === "display_math") mathPosition = position;
      });
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, mathPosition)));
      const mathInput = view.dom.querySelector<HTMLTextAreaElement>(
        ".scient-markdown-math-source",
      )!;
      mathInput.focus();
      const sourceBeforeNestedKeys = controller.session.session.draftSource;
      // Equation undo now uses the owning ProseMirror history; other native keys stay local.
      for (const key of ["a", "c", "x", "v", "b"] as const) {
        const event = new KeyboardEvent(
          "keydown",
          nativeShortcut({
            key,
            code: `Key${key.toUpperCase()}`,
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
          }),
        );
        await act(() => mathInput.dispatchEvent(event));
        expect(event.defaultPrevented, `${key} must remain native to the math input`).toBe(false);
      }
      expect(sidebarToggle).not.toHaveBeenCalled();
      expect(controller.session.session.draftSource).toBe(sourceBeforeNestedKeys);

      const nestedMathLink = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "k",
          code: "KeyK",
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      );
      await act(() => mathInput.dispatchEvent(nestedMathLink));
      expect(nestedMathLink.defaultPrevented).toBe(true);
      expect(commandPaletteToggle).not.toHaveBeenCalled();
      expect(controller.getSnapshot().linkEditRequest).toBe(0);

      const nestedMathFind = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "f",
          code: "KeyF",
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      );
      await act(() => mathInput.dispatchEvent(nestedMathFind));
      expect(nestedMathFind.defaultPrevented).toBe(true);
      const nestedMathFindInput = await vi.waitFor(() => {
        const input = host.querySelector<HTMLInputElement>("[aria-label='Find text']");
        expect(document.activeElement).toBe(input);
        return input!;
      });
      await act(() =>
        nestedMathFindInput.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      await vi.waitFor(() => expect(document.activeElement).toBe(mathInput));

      let codePosition = -1;
      view.state.doc.descendants((node, position) => {
        if (node.type.name === "code_block") codePosition = position;
      });
      await act(() => {
        view.dispatch(
          view.state.tr.setSelection(NodeSelection.create(view.state.doc, codePosition)),
        );
      });
      const codeEditor = await vi.waitFor(() => {
        const editor = view.dom.querySelector<HTMLElement>(
          ".scient-markdown-code-editor .cm-content",
        );
        expect(editor).not.toBeNull();
        return editor!;
      });
      codeEditor.focus();
      const sourceBeforeCodeKeys = controller.session.session.draftSource;
      for (const key of ["a", "c", "x", "v", "b"] as const) {
        await act(() =>
          codeEditor.dispatchEvent(
            new KeyboardEvent(
              "keydown",
              nativeShortcut({
                key,
                code: `Key${key.toUpperCase()}`,
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
              }),
            ),
          ),
        );
      }
      expect(sidebarToggle).not.toHaveBeenCalled();
      expect(controller.session.session.draftSource).toBe(sourceBeforeCodeKeys);
      // Embedded code shares document undo, while other nested shortcuts remain local.
      await act(() =>
        codeEditor.dispatchEvent(
          new KeyboardEvent(
            "keydown",
            nativeShortcut({
              key: "z",
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        ),
      );
      expect(controller.session.session.draftSource).not.toBe(sourceBeforeCodeKeys);
      await act(() =>
        codeEditor.dispatchEvent(
          new KeyboardEvent(
            "keydown",
            nativeShortcut({
              key: "y",
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        ),
      );
      expect(controller.session.session.draftSource).toBe(sourceBeforeCodeKeys);
      const nestedCodeLink = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "k",
          code: "KeyK",
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      );
      await act(() => codeEditor.dispatchEvent(nestedCodeLink));
      expect(nestedCodeLink.defaultPrevented).toBe(true);
      expect(commandPaletteToggle).not.toHaveBeenCalled();
      expect(controller.getSnapshot().linkEditRequest).toBe(0);

      const nestedCodeFind = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "f",
          code: "KeyF",
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      );
      await act(() => codeEditor.dispatchEvent(nestedCodeFind));
      expect(nestedCodeFind.defaultPrevented).toBe(true);
      const nestedCodeFindInput = await vi.waitFor(() => {
        const input = host.querySelector<HTMLInputElement>("[aria-label='Find text']");
        expect(document.activeElement).toBe(input);
        return input!;
      });
      await act(() =>
        nestedCodeFindInput.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      await vi.waitFor(() => expect(document.activeElement).toBe(codeEditor));

      outside.dispatchEvent(
        new KeyboardEvent("keydown", nativeShortcut({ key: "b", bubbles: true, ctrlKey: true })),
      );
      outside.dispatchEvent(
        new KeyboardEvent("keydown", nativeShortcut({ key: "k", bubbles: true, ctrlKey: true })),
      );
      expect(sidebarToggle).toHaveBeenCalledOnce();
      expect(commandPaletteToggle).toHaveBeenCalledOnce();
      outside.dispatchEvent(
        new KeyboardEvent(
          "keydown",
          nativeShortcut({ key: "f", bubbles: true, cancelable: true, ctrlKey: true }),
        ),
      );
      expect(chatFind).toHaveBeenCalledOnce();
      expect(findCapture.at(-1)).toEqual({ defaultPrevented: false, command: "chat.find" });
    } finally {
      window.removeEventListener("keydown", onSidebarShortcut, true);
      window.removeEventListener("keydown", onPaletteShortcut);
      window.removeEventListener("keydown", onChatFindShortcut, true);
    }
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
