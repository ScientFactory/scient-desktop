import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../../test/render";
import { useState } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { reconcileMarkdown, type MarkdownReconciliation } from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectWriteFileError } from "@t3tools/contracts/project";
import {
  coordinatorHistoryLeaseMembers,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import { ScientMarkdownPersistenceNotice } from "./ScientMarkdownPersistenceNotice";
import { classifyMarkdownPersistenceFailure } from "../persistence/markdownPersistenceTransport";
import {
  MarkdownPersistenceRegistry,
  keepBothVersions,
} from "../persistence/markdownPersistenceRegistry";
import {
  RecoveryCopyFailure,
  type RecoveryCopyFailureKind,
} from "../persistence/markdownDraftCheckpoint";
import {
  markdownViewTransition,
  resolveMarkdownRenderedState,
} from "../../fileOpening/fileOpeningPolicy";

describe("Markdown persistence feedback", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    for (const root of _fixture.root0.splice(0)) await act(async () => await root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    _clearOwnedDOM(_fixture);
  }
  async function mount(
    _fixture: _Fixture,
    coordinator: DocumentPersistenceCoordinator<MarkdownReconciliation>,
    extra: Partial<Parameters<typeof ScientMarkdownPersistenceNotice>[0]> = {},
    leaseOverrides: Partial<MarkdownPersistenceLease> = {},
  ) {
    const persistence: MarkdownPersistenceLease = {
      target: {
        environmentId: EnvironmentId.make("test"),
        cwd: "/synthetic",
        relativePath: "notes.md",
      },
      documentId: "fixture-document",
      owner: undefined,
      beginMove: () => null,
      getSnapshot: coordinator.getSnapshot,
      registerUnpublishedInput: () => () => {},
      getPendingInput: () => null,
      getRenameIntent: () => null,
      canEditPendingInput: () => true,
      claimPendingInput: () => true,
      releasePendingInputClaim: () => {},
      retainPendingInput: () => true,
      subscribe: coordinator.subscribe,
      change: (source, version) => coordinator.change(source, version),
      applyEdit: coordinator.applyEdit.bind(coordinator),
      ...coordinatorHistoryLeaseMembers(coordinator),
      noteFreshnessHint: () => coordinator.noteFreshnessHint(),
      flushNow: () => coordinator.flushNow(),
      recreateMissingCurrent: () => coordinator.recreateMissingCurrent(),
      retry: () => coordinator.retry(),
      refresh: () => coordinator.refresh(),
      resolveRetainedAttention: (recoveryId, currentRevision) =>
        coordinator.resolveRetainedAttention(recoveryId, currentRevision),
      noteMutationFailure: (error) => coordinator.noteMutationFailure(error),
      resolveWithLocal: (revision) => coordinator.resolveWithLocal(revision),
      resolveWithDisk: () => coordinator.resolveWithDisk(),
      resolveRestoredDraft: (choice) => coordinator.resolveRestoredDraft(choice),
      restoreRecovery: () => coordinator.restoreRecovery(),
      holdForRename: () => coordinator.holdForRename(),
      registerExternalProjection: () => () => {},
      resumeExternalUpdates: () => coordinator.resumeExternalUpdates(),
      release: () => {},
      ...leaseOverrides,
    };
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(
      async () =>
        await root.rerender(
          <ScientMarkdownPersistenceNotice persistence={persistence} {...extra} />,
        ),
    );
    return host;
  }

  function click(host: HTMLElement, text: string) {
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === text,
    );
    expect(button).toBeDefined();
    button!.click();
  }

  it("returns to Rich past an outstanding source-line reveal without publishing pending input", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const write = vi.fn(async () => ({ revision: "r1" }));
    const registry = new MarkdownPersistenceRegistry({
      createTransport: () => ({
        write,
        read: async () => ({ source: "Saved source", revision: "r0" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const target = {
      environmentId: EnvironmentId.make("return-rich"),
      cwd: "/synthetic",
      relativePath: "paper.md",
    };
    const lease = registry.acquire(target, {
      relativePath: "paper.md",
      contents: "Saved source",
      revision: "r0",
      byteLength: 12,
      truncated: false,
    })!;
    const pending = { message: "Pending input", payload: { text: "Keep this input" } };
    lease.retainPendingInput(pending);
    const revealRequestId = 7;
    function PanelViewState() {
      const [state, setState] = useState(
        markdownViewTransition(false, target.relativePath, revealRequestId - 1),
      );
      // This is the panel's actual gate for a non-null source-line reveal.
      const revealHandled =
        state.handledReveal?.path === target.relativePath &&
        state.handledReveal.requestId === revealRequestId;
      const citationRevealActive = state.dismissedCitationReveal !== revealRequestId;
      const rich = resolveMarkdownRenderedState(
        state.preferred,
        citationRevealActive,
        revealHandled,
      );
      return (
        <>
          <ScientMarkdownPersistenceNotice
            persistence={lease}
            onReturnToRich={() =>
              setState(markdownViewTransition(true, target.relativePath, revealRequestId))
            }
          />
          <div data-view>{rich ? "Rich editor" : "Source editor"}</div>
        </>
      );
    }
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(async () => await root.rerender(<PanelViewState />));
    expect(host.querySelector("[data-view]")?.textContent).toBe("Source editor");
    await act(() => click(host, "Return to Rich"));
    expect(host.querySelector("[data-view]")?.textContent).toBe("Rich editor");
    expect(lease.getPendingInput()).toBe(pending);
    expect(lease.getSnapshot().draftSource).toBe("Saved source");
    expect(write).not.toHaveBeenCalled();
    lease.release();
  });

  it("compares a restored draft on demand without resolving it on dismissal", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const write = vi.fn(async () => ({ revision: "written" }));
    const read = vi.fn(async () => ({ source: "new on disk", revision: "r1" }));
    read.mockRejectedValueOnce(new Error("connection interrupted"));
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "base",
      revision: "r0",
      draftSource: "my draft",
      keepLocalOverConflicts: true,
      initialConflict: { externalSource: "new on disk", externalRevision: "r1" },
      write,
      read,
      classifyFailure: () => "terminal",
    });
    const host = await mount(_fixture, coordinator);
    await act(async () => {
      await coordinator.refresh();
    });
    expect(host.textContent).not.toContain("Couldn’t save");
    await act(() => click(host, "Retry read"));
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
    await act(() => click(host, "Review changes"));
    const review = document.querySelector<HTMLElement>('[data-slot="popover-popup"]')!;
    expect(review.textContent).toContain("new on disk");
    expect(review.textContent).toContain("my draft");
    await act(() => review.querySelector<HTMLButtonElement>('[aria-label="Cancel"]')!.click());
    expect(coordinator.getSnapshot().restoredDraft).toBe(true);
    expect(write).not.toHaveBeenCalled();
    await act(() => click(host, "Review changes"));
    await act(() => click(document.body, "Use the file"));
    expect(coordinator.getSnapshot().draftSource).toBe("new on disk");
    expect(coordinator.getSnapshot().recoverySource).toBe("my draft");
    expect(write).not.toHaveBeenCalled();
  });

  it("asks about typing held back from a changed text file, and does what is chosen", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    let disk = { source: "theirs", revision: "r1" };
    const saved: string[] = [];
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: keepBothVersions,
      source: "base",
      revision: "r0",
      draftSource: "mine",
      initialConflict: { externalSource: disk.source, externalRevision: disk.revision },
      write: async ({ source, expectedRevision }) => {
        if (expectedRevision !== disk.revision) throw new Error("changed");
        saved.push(source);
        return { revision: "written" };
      },
      read: async () => disk,
      classifyFailure: () => "conflict",
    });
    const target = {
      environmentId: EnvironmentId.make("test"),
      cwd: "/synthetic",
      relativePath: "refs.bib",
    };
    const host = await mount(_fixture, coordinator, {}, { target });
    const choose = async (choice: string, draftSource: string) => {
      expect(host.textContent).toContain("File changed on disk");
      expect(saved).toEqual([]);
      await act(() => click(host, "Review changes"));
      await act(() => click(document.body, choice));
      expect(coordinator.getSnapshot()).toMatchObject({
        draftSource,
        conflict: null,
        pending: false,
      });
    };
    await choose("Use the file", "theirs");
    expect(saved).toEqual([]);
    disk = { source: "theirs too", revision: "r2" };
    await act(async () => {
      coordinator.change("mine again");
      await coordinator.refresh();
    });
    await choose("Keep my draft", "mine again");
    expect(saved).toEqual(["mine again"]);
  });

  it("keeps saving and gives the reason and a way to keep the text, not a Try again", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let attempts = 0;
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write: async () => {
        attempts++;
        throw new ProjectWriteFileError({
          cwd: "/synthetic",
          relativePath: "notes.md",
          failure: "operation_failed",
          osErrorCode: "ENOSPC",
          publicationOutcome: "unchanged",
        });
      },
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: classifyMarkdownPersistenceFailure,
      retryDelaysMs: [10, 20],
    });
    const host = await mount(_fixture, coordinator);
    await act(async () => {
      coordinator.change("B");
      void coordinator.flushNow();
      await vi.advanceTimersByTimeAsync(10);
    });
    // Still retrying: nothing to act on yet.
    expect(host.querySelector("[role=region]")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(attempts).toBeGreaterThan(3);
    const region = host.querySelector("[role=region]")!;
    expect(region.textContent).toContain("Couldn’t save: the disk is full");
    expect(region.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await act(() => {
      region.querySelector<HTMLElement>('[tabindex="0"]')!.focus();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(document.body.textContent).toContain(
      "Your text is still here, and Scient keeps trying.",
    );
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Save a copy",
      "Details",
    ]);
    expect(coordinator.getSnapshot()).toMatchObject({ attention: null, draftSource: "B" });
  });

  it("names an unreadable recovery copy as the reason a save stopped", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write: async () => {
        throw new Error("admission refused", {
          cause: new RecoveryCopyFailure({ kind: "damaged", message: "private storage detail" }),
        });
      },
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: () => "terminal",
    });
    const host = await mount(fixture, coordinator);
    await act(async () => {
      coordinator.change("B");
      await coordinator.flushNow();
    });
    const region = host.querySelector("[role=region]")!;
    expect(region.textContent).toContain("Couldn’t save: this file’s recovery copy is damaged");
    expect(region.textContent).not.toContain("private storage detail");
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toContain(
      "Save a copy",
    );
  });

  it("says once that unsaved text has no recovery copy, and clears when copies resume", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write: async () => ({ revision: "rB" }),
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: () => "transient",
      debounceMs: 60_000,
    });
    let status: RecoveryCopyFailureKind | null = null;
    const listeners = new Set<() => void>();
    const host = await mount(
      fixture,
      coordinator,
      {},
      {
        getRecoveryCopyStatus: () => status,
        subscribe: (listener) => {
          listeners.add(listener);
          const unsubscribe = coordinator.subscribe(listener);
          return () => {
            listeners.delete(listener);
            unsubscribe();
          };
        },
      },
    );
    const setStatus = (next: RecoveryCopyFailureKind | null) =>
      act(() => {
        status = next;
        for (const listener of listeners) listener();
      });
    // Nothing unsaved: nothing to say.
    await setStatus("full");
    expect(host.querySelector("[role=region]")).toBeNull();
    await act(() => {
      coordinator.change("B");
    });
    const region = host.querySelector("[role=region]")!;
    expect(region.textContent).toContain("Changes aren’t backed up: recovery storage is full");
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Save a copy",
    ]);
    await setStatus(null);
    expect(host.querySelector("[role=region]")).toBeNull();
  });

  it("offers an explicit retry after a project save stops", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error("Paused"))
      .mockResolvedValue({ revision: "rB" });
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write,
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: () => "transient",
    });
    const host = await mount(fixture, coordinator);
    await act(async () => {
      coordinator.change("B");
      expect(await coordinator.flushNow({ stopOnConflict: true })).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(write).toHaveBeenCalledOnce();
    await act(() => click(host, "Retry"));
    expect(write).toHaveBeenCalledTimes(2);
    expect(coordinator.getSnapshot()).toMatchObject({ baselineSource: "B", pending: false });
    expect(host.querySelector("[role=region]")).toBeNull();
  });

  it("keeps one actionable failure after the retry budget is exhausted", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write: async () => {
        throw new Error("offline");
      },
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: () => "transient",
      retryDelaysMs: [10, 20],
    });
    const host = await mount(_fixture, coordinator);
    await act(async () => {
      coordinator.change("B");
      void coordinator.flushNow();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(host.querySelectorAll("[role=region]")).toHaveLength(1);
    expect(coordinator.getSnapshot().draftSource).toBe("B");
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
