import { render as _fixtureRender, type Screen, act, fakeTimers } from "../../../test/render";
import { createTestCheckpointStore } from "~/scient/markdownEditor/persistence/markdownDraftCheckpointTestkit";
import type * as MarkdownCheckpointModule from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import { EnvironmentId, type ProjectReadFileResult } from "@t3tools/contracts";
import type { MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import {
  createLatexEditorSourceSnapshot,
  latexOwnedSourcePatch,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

const { analyticsBegin, analyticsFinish } = vi.hoisted(() => {
  const analyticsFinish = vi.fn();
  return { analyticsFinish, analyticsBegin: vi.fn(() => analyticsFinish) };
});
vi.mock("~/scient/analytics/client", () => ({ beginScientUiOperation: analyticsBegin }));

const { disk, diskChanges, denied, optimistic, visual, saveProject, projectState } = vi.hoisted(
  () => ({
    // Tells mounted file queries that a file on disk changed, as the workspace watcher does.
    diskChanges: { version: 0, listeners: new Set<() => void>() },
    // Files that are there but the workspace may not read.
    denied: new Set<string>(),
    // Text another editor holds for a file and has not saved yet.
    optimistic: new Map<string, string>(),
    projectState: {
      current: { pending: false, error: null } as {
        pending: boolean;
        error: string | null;
        sourceKey?: string;
      },
    },
    saveProject: { current: null as null | (() => Promise<boolean>) },
    // What is on disk for each file of the synthetic workspace.
    disk: new Map<string, { source: string; revision: string; readOnly?: boolean }>(),
    visual: {
      props: null as null | {
        source: string;
        disabled: boolean;
        sourceSnapshot: LatexEditorSourceSnapshot;
        fileRevision: string;
        projectRecovery: ProjectRecovery;
        prepareIncludedFiles: (paths: readonly string[]) => Promise<boolean>;
        onEdit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome;
        flushReferenceEdits: () => Promise<boolean>;
        confirmedReferenceSource: () => string | null;
        sourceError: string | null;
        resolveSourceOwner?: ResolveLatexSourceOwner;
      },
    },
  }),
);
vi.mock("~/state/projects", () => ({
  projectEnvironment: { fileChanges: () => ({}) },
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  const { AsyncResult } = await import("effect/reactivity");
  return { ...actual, useAtomValue: () => AsyncResult.initial() };
});
vi.mock("~/components/files/projectFilesQueryState", async () => {
  const { ProjectReadFileError } = await import("@t3tools/contracts");
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    diskChanges.listeners.add(listener);
    return () => diskChanges.listeners.delete(listener);
  };
  return {
    useProjectFileQuery: (_environment: unknown, cwd: string, file: string, enabled: boolean) => {
      useSyncExternalStore(subscribe, () => diskChanges.version);
      const onDisk = enabled ? disk.get(file) : undefined;
      // A file that is not there, or one it may not read, fails its read as the server reports
      // it, from a host that cannot also prove the absence race-free.
      if (enabled && (onDisk === undefined || denied.has(file))) {
        const readError = new ProjectReadFileError({
          cwd,
          relativePath: file,
          failure: "operation_failed",
          operation: "realpath-target",
          reason: onDisk === undefined ? "not_found" : "permission_denied",
          osErrorCode: onDisk === undefined ? "ENOENT" : "EACCES",
        });
        return {
          data: null,
          authoritativeData: null,
          error: readError.message,
          readError,
          isMissing: false,
          refresh: () => {},
        };
      }
      const data =
        onDisk === undefined
          ? null
          : {
              relativePath: file,
              contents: onDisk.source,
              revision: onDisk.revision,
              readOnly: onDisk.readOnly,
            };
      const unsaved = optimistic.get(file);
      return {
        data: data && unsaved !== undefined ? { ...data, contents: unsaved } : data,
        authoritativeData: data,
        error: null,
        readError: null,
        isMissing: false,
        refresh: () => {},
      };
    },
  };
});
vi.mock("~/scient/markdownEditor/persistence/markdownPersistenceTransport", () => ({
  createMarkdownPersistenceTransport: vi.fn(),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownDraftCheckpoint", async (importOriginal) => {
  const actual = await importOriginal<typeof MarkdownCheckpointModule>();
  return { ...actual, indexedDbMarkdownDrafts: createTestCheckpointStore() };
});
// Counted, so a test can tell how often a project is assembled.
vi.mock("./latexProjectVisual", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./latexProjectVisual")>();
  return { ...actual, assembleVisualProject: vi.fn(actual.assembleVisualProject) };
});
vi.mock("./LatexVisualEditor", () => ({
  LatexVisualEditor: (props: NonNullable<typeof visual.props>) => {
    visual.props = props;
    return null;
  },
}));

import {
  markdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { createMarkdownPersistenceTransport } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";

import { assembleVisualProject } from "./latexProjectVisual";
import { bibliographyChangePublished } from "./latexBibliographyModel";
import { LatexProjectVisualEditor } from "./LatexProjectVisualEditor";
import { applyVisualFileEdit } from "./latexVisualFileEdit";
import { latexBlockReplacement } from "./latexBlockConversion";
import type { ResolveLatexSourceOwner } from "./latexVisualSelection";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { clearVisualDraft, flushVisualDraft, readPersistedVisualDraft } from "./visualDrafts";
import { canApplyRecovery, readStartupRecovery, type ProjectRecovery } from "./visualRecovery";

const environmentId = EnvironmentId.make("project-retirement");
const path = "main.tex";
const tex = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
const RECOVERED = tex("Recovered and not saved yet");

function replaceVisualText(
  source: string,
  from: string,
  to: string,
  snapshot = visual.props!.sourceSnapshot,
): LatexVisualEditOutcome {
  const start = source.indexOf(from);
  if (start < 0) throw new Error("Missing owned fixture text");
  const patch = latexOwnedSourcePatch(source, start, start + from.length, to);
  return visual.props!.onEdit({
    snapshot,
    edit: { source, patches: patch ? [patch] : [] },
  });
}

describe("retiring the project's recovery copy", () => {
  let workspace = 0;
  let cwd = "";
  let KEY = "";
  let SLOT = "";
  let record = "";

  let leases: MarkdownPersistenceLease[];
  let completeWrite: (() => void) | null;
  let writeStarted: Promise<void>;
  let announceWrite: () => void;
  const resetWriteReceipt = () => {
    const receipt = Promise.withResolvers<void>();
    writeStarted = receipt.promise;
    announceWrite = receipt.resolve;
  };
  const acknowledge = async () => {
    await writeStarted;
    const complete = completeWrite;
    if (complete === null) throw new Error("No native publication to acknowledge");
    completeWrite = null;
    resetWriteReceipt();
    complete();
  };
  let writes: number;
  let writePaths: string[];

  const acquire = (file: string, owner?: object) => {
    const onDisk = disk.get(file)!;
    const initial: ProjectReadFileResult = {
      relativePath: file,
      contents: onDisk.source,
      revision: onDisk.revision,
      byteLength: onDisk.source.length,
      truncated: false,
    };
    const lease = markdownPersistenceRegistry.acquire(
      { environmentId, cwd, relativePath: file },
      initial,
      undefined,
      owner,
    )!;
    leases.push(lease);
    return lease;
  };

  /** The surface's wiring around the project editor: the open file's session and its pending flag. */
  function Surface(props: {
    lease: MarkdownPersistenceLease;
    echo?: LatexEditorSourceSnapshot;
    /** The root the open file is shown through; the open file itself by default. */
    root?: string | null;
  }) {
    const snapshot = useSyncExternalStore(props.lease.subscribe, props.lease.getSnapshot);
    const [stored, setStored] = useState<{
      version: number;
      snapshot: LatexEditorSourceSnapshot;
    } | null>(null);
    const rendered =
      stored !== null &&
      stored.version === snapshot.editVersion &&
      stored.snapshot.source === snapshot.draftSource
        ? stored
        : {
            version: snapshot.editVersion,
            snapshot: createLatexEditorSourceSnapshot(snapshot.draftSource),
          };
    if (rendered !== stored) setStored(rendered);
    // The binding an accepted edit made, before the render that shows it.
    const binding = useRef(rendered);
    useLayoutEffect(() => {
      binding.current = rendered;
    });
    return (
      <LatexProjectVisualEditor
        environmentId={environmentId}
        cwd={cwd}
        relativePath={props.lease.target.relativePath}
        rootRelativePath={props.root === undefined ? props.lease.target.relativePath : props.root}
        source={props.echo?.source ?? snapshot.draftSource}
        sourceSnapshot={props.echo ?? rendered.snapshot}
        fileRevision={snapshot.baselineRevision}
        fileTruncated={false}
        selectedPending={snapshot.pending}
        draftKey="unused"
        disabled={false}
        onEdit={(request) => {
          const bound = binding.current;
          const current = props.lease.getSnapshot();
          if (
            !bound ||
            request.snapshot.id !== bound.snapshot.id ||
            bound.version !== current.editVersion ||
            request.edit.source !== current.draftSource
          )
            return { accepted: false, reason: "The fixture source changed." };
          // The production surface's step: plan against the open file's owner, then apply.
          const outcome = applyVisualFileEdit(props.lease, bound.version, request);
          if (!outcome.accepted || outcome.snapshot === request.snapshot) return outcome;
          binding.current = {
            version: props.lease.getSnapshot().editVersion,
            snapshot: outcome.snapshot,
          };
          setStored(binding.current);
          return outcome;
        }}
        flushReferenceEdits={props.lease.flushNow}
        documentPersistence={[props.lease]}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onOpenFileSource={() => {}}
        onSaved={() => {}}
        onProjectStateChange={() => {}}
      />
    );
  }
  /** A surface whose open file is fixed text, for tests that only vary its includes. */
  function FixedSurface(props: { source: string; onEdit?: () => boolean }) {
    const [sourceSnapshot, setSourceSnapshot] = useState(() =>
      createLatexEditorSourceSnapshot(props.source),
    );
    if (sourceSnapshot.source !== props.source)
      setSourceSnapshot(createLatexEditorSourceSnapshot(props.source));
    return (
      <LatexProjectVisualEditor
        environmentId={environmentId}
        cwd={cwd}
        relativePath={path}
        rootRelativePath={path}
        source={props.source}
        sourceSnapshot={sourceSnapshot}
        fileRevision="r1"
        fileTruncated={false}
        selectedPending={false}
        draftKey="unused"
        flushReferenceEdits={() => Promise.resolve(true)}
        disabled={false}
        registerSaveProject={(save) => (saveProject.current = save)}
        onEdit={() => {
          props.onEdit?.();
          return { accepted: false, reason: "The fixture root is read-only." };
        }}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onOpenFileSource={() => {}}
        onSaved={() => {}}
        onProjectStateChange={(state) => (projectState.current = state)}
      />
    );
  }

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(await _fixtureRender(null, { router: false }));
    _fixture.stack.use(fakeTimers());
    analyticsBegin.mockClear();
    analyticsFinish.mockClear();
    cwd = `/synthetic-retirement-${(workspace += 1)}`;
    KEY = `${environmentId}\0${cwd}\0project-visual:${path}`;
    SLOT = `scient:latex-visual-draft:source:${KEY}`;
    record = JSON.stringify({ source: RECOVERED, baseRevision: "r1" });
    localStorage.clear();
    clearVisualDraft(KEY);
    disk.clear();
    denied.clear();
    optimistic.clear();
    visual.props = null;
    _fixture.containers = [];
    _fixture.root0 = [];
    leases = [];
    writes = 0;
    writePaths = [];
    completeWrite = null;
    resetWriteReceipt();
    vi.mocked(createMarkdownPersistenceTransport).mockImplementation((target) => ({
      write: (intent: MarkdownSaveIntent) =>
        new Promise((resolve, reject) => {
          // A session left unsaved by an earlier test belongs to another workspace.
          if (target.cwd !== cwd) return;
          // The workspace refuses a write planned over an older revision.
          if (intent.expectedRevision !== disk.get(target.relativePath)!.revision) {
            reject("conflict");
            return;
          }
          writes += 1;
          writePaths.push(target.relativePath);
          completeWrite = () => {
            const revision = `saved-${writes}`;
            disk.set(target.relativePath, { source: intent.source, revision });
            resolve({ revision });
          };
          announceWrite();
        }),
      read: async () => disk.get(target.relativePath)!,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: () => () => {},
      project: () => {},
    }));
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    for (const root of _fixture.root0) await act(async () => await root.unmount());
    for (const container of _fixture.containers) container.remove();
    for (const lease of leases) lease.release();
    clearVisualDraft(KEY);
    for (const file of disk.keys()) clearVisualDraft(`${environmentId}\0${cwd}\0${file}`);
    vi.unstubAllGlobals();
  }

  async function mount(_fixture: _Fixture, element: React.ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = _fixture.stack.use(
      await _fixtureRender(null, { container: container, router: false }),
    );
    _fixture.containers.push(container);
    _fixture.root0.push(root);
    await act(async () => await root.rerender(element));
    return async (next: React.ReactElement) => await act(async () => await root.rerender(next));
  }
  const settle = async (ms: number) => await act(() => vi.advanceTimersByTimeAsync(ms));

  it("keeps a prepared owned edit and its exact undo across a same-owner filename rename", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("% preserve 😀\r\nBefore \\textit{original} after.\r\n\\input{chapter}");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Read-only chapter.\r\n", revision: "c1", readOnly: true });
    const selected = acquire(path, {});
    const render = await mount(_fixture, <Surface lease={selected} />);
    const prepared = visual.props!.sourceSnapshot;
    const ownerId = selected.documentId;
    await act(async () => {
      const move = selected.beginMove({ environmentId, cwd, relativePath: "renamed.tex" });
      expect(move).not.toBeNull();
      if (!move) throw new Error("Owned rename refused");
      expect(await move.preflight()).toBe("empty");
      const intent = await move.admitRename();
      disk.set("renamed.tex", disk.get(path)!);
      disk.delete(path);
      expect(
        await move.acknowledgeRename({
          destinationRelativePath: "renamed.tex",
          revision: intent.expectedRevision,
        }),
      ).toBe(true);
      expect(await move.commit()).toBe(true);
      move.finish();
    });
    await render(<Surface lease={selected} />);
    // The field/history authority is still the one that captured the edit.
    expect(visual.props!.sourceSnapshot.id).toBe(prepared.id);
    await act(async () => {
      const accepted = replaceVisualText(prepared.source, "original", "edited", prepared);
      expect(accepted.accepted).toBe(true);
      if (!accepted.accepted) throw new Error("Prepared owned edit refused after rename");
      expect(selected.getSnapshot().draftSource).toBe(original.replace("original", "edited"));
      expect(accepted.inverseEdit.physical).toEqual([
        {
          path: "renamed.tex",
          documentId: ownerId,
          source: original.replace("original", "edited"),
          patches: [
            latexOwnedSourcePatch(
              original.replace("original", "edited"),
              original.indexOf("original"),
              original.indexOf("original") + "edited".length,
              "original",
            ),
          ],
        },
      ]);
      expect(
        visual.props!.onEdit({ snapshot: accepted.snapshot, edit: accepted.inverseEdit }).accepted,
      ).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(selected.getSnapshot().pending).toBe(false);
    expect(writes).toBe(0);
    await act(async () => {
      expect(replaceVisualText(visual.props!.source, "original", "published").accepted).toBe(true);
      const saved = selected.flushNow();
      await acknowledge();
      expect(await saved).toBe(true);
    });
    expect(writePaths).toEqual(["renamed.tex"]);
    expect(disk.has(path)).toBe(false);
    expect(disk.get("renamed.tex")!.source).toBe(original.replace("original", "published"));
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\r\n");
  });

  it("rejects prepared authority when the same owner moves into another root directory", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path, {});
    const render = await mount(_fixture, <Surface lease={selected} />);
    const prepared = visual.props!.sourceSnapshot;
    await act(async () => {
      const move = selected.beginMove({ environmentId, cwd, relativePath: "other/main.tex" });
      expect(move).not.toBeNull();
      if (!move) throw new Error("Owned move refused");
      expect(await move.preflight()).toBe("empty");
      const intent = await move.admitRename();
      disk.set("other/main.tex", disk.get(path)!);
      disk.delete(path);
      expect(
        await move.acknowledgeRename({
          destinationRelativePath: "other/main.tex",
          revision: intent.expectedRevision,
        }),
      ).toBe(true);
      expect(await move.commit()).toBe(true);
      move.finish();
    });
    await render(<Surface lease={selected} />);
    await act(async () => {
      expect(replaceVisualText(prepared.source, "Original", "Stale", prepared).accepted).toBe(
        false,
      );
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(writes).toBe(0);
  });

  it("rejects prepared authority for a byte-equal replacement owner at a new filename", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const first = acquire(path);
    const render = await mount(_fixture, <Surface lease={first} />);
    const prepared = visual.props!.sourceSnapshot;
    disk.set("replacement.tex", { source: original, revision: "r1" });
    const replacement = acquire("replacement.tex");
    expect(replacement.documentId).not.toBe(first.documentId);
    await render(<Surface lease={replacement} />);
    await act(async () => {
      expect(replaceVisualText(prepared.source, "Original", "Stale", prepared).accepted).toBe(
        false,
      );
    });
    expect(first.getSnapshot().draftSource).toBe(original);
    expect(replacement.getSnapshot().draftSource).toBe(original);
    expect(writes).toBe(0);
  });

  it("rejects selected-file authority after native bytes change away and back", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    const prepared = visual.props!.sourceSnapshot;
    await act(async () => {
      selected.change(tex("Temporary body."), selected.getSnapshot().editVersion);
      selected.change(original, selected.getSnapshot().editVersion);
      expect(replaceVisualText(prepared.source, "Original", "Stale", prepared).accepted).toBe(
        false,
      );
    });
    await act(async () => {
      expect(replaceVisualText(prepared.source, "Original", "Current").accepted).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(tex("Current body."));
  });

  it("routes pre-rename history inverses to the moved owner after a revision-only save receipt", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("% exact 😀 bytes\r\nBefore \\textit{original} after.\r\n");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path, {});
    const render = await mount(_fixture, <Surface lease={selected} />);
    let accepted!: LatexVisualEditOutcome;
    await act(async () => {
      accepted = replaceVisualText(visual.props!.source, "original", "edited");
      expect(accepted.accepted).toBe(true);
      const saved = selected.flushNow();
      await acknowledge();
      expect(await saved).toBe(true);
    });
    if (!accepted.accepted) throw new Error("Owned history edit refused");
    const history = accepted;
    expect(history.inverseEdit.physical![0]!.path).toBe(path);
    expect(visual.props!.sourceSnapshot.id).toBe(history.snapshot.id);
    await act(async () => {
      const move = selected.beginMove({ environmentId, cwd, relativePath: "history-renamed.tex" });
      expect(move).not.toBeNull();
      if (!move) throw new Error("Owned history rename refused");
      expect(await move.preflight()).toBe("empty");
      const intent = await move.admitRename();
      disk.set("history-renamed.tex", disk.get(path)!);
      disk.delete(path);
      expect(
        await move.acknowledgeRename({
          destinationRelativePath: "history-renamed.tex",
          revision: intent.expectedRevision,
        }),
      ).toBe(true);
      expect(await move.commit()).toBe(true);
      move.finish();
    });
    await render(<Surface lease={selected} />);
    await act(async () => {
      const restored = visual.props!.onEdit({
        snapshot: history.snapshot,
        edit: history.inverseEdit,
      });
      expect(restored.accepted).toBe(true);
      if (!restored.accepted) throw new Error("Owned history inverse refused after rename");
      expect(restored.inverseEdit.physical![0]!.path).toBe("history-renamed.tex");
      expect(restored.inverseEdit.physical![0]!.documentId).toBe(selected.documentId);
      const saved = selected.flushNow();
      await acknowledge();
      expect(await saved).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(writePaths).toEqual([path, "history-renamed.tex"]);
    expect(disk.has(path)).toBe(false);
    expect(disk.get("history-renamed.tex")!.source).toBe(original);
  });

  it("keeps accepted native bytes and undo authority when a render echoes old selected props", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path);
    const render = await mount(_fixture, <Surface lease={selected} />);
    const echo = visual.props!.sourceSnapshot;
    let accepted!: LatexVisualEditOutcome;
    await act(async () => {
      accepted = replaceVisualText(echo.source, "Original", "Edited", echo);
      expect(accepted.accepted).toBe(true);
    });
    if (!accepted.accepted) throw new Error("Owned fixture edit refused");
    const owned = accepted;
    await render(<Surface lease={selected} echo={echo} />);
    expect(visual.props!.source).toBe(tex("Edited body."));
    expect(visual.props!.sourceSnapshot.id).toBe(owned.snapshot.id);
    await act(async () => {
      expect(
        visual.props!.onEdit({ snapshot: owned.snapshot, edit: owned.inverseEdit }).accepted,
      ).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(selected.getSnapshot().pending).toBe(false);
    expect(writes).toBe(0);
  });

  it("keeps the newly included chapter out of root-only recovery before the render catches up", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const original = tex("Intro.");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Short.", revision: "c1" });
    await mount(_fixture, <Surface lease={acquire(path)} />);
    let loaded!: Promise<boolean>;
    await act(() => {
      loaded = visual.props!.prepareIncludedFiles(["chapter.tex"]);
    });
    await settle(20);
    expect(await loaded).toBe(true);
    await act(() => {
      const props = visual.props!;
      const result = replaceVisualText(props.source, "Intro.", "Intro.\n\n\\input{chapter}");
      if (!result.accepted) throw new Error(result.reason);
      expect(result.snapshot.source).toContain("Short.");
      props.projectRecovery.checkpoint(result.snapshot);
      expect(flushVisualDraft(KEY)).toBe(true);
      const offer = readStartupRecovery(KEY, { source: original }).recovery!;
      expect(offer.source).toContain("Short.");
      expect(canApplyRecovery(offer, original, { source: original, singleFile: true })).toBe(false);
    });
  });

  it("recovers both physical edits before the file timers and retires only after both receipts", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const original = tex("Intro.\n\n\\input{chapter}\n\n\\input{other}");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Chapter.", revision: "c1" });
    disk.set("other.tex", { source: "Unchanged.".repeat(3000), revision: "o1" });
    const root = acquire(path);
    const chapter = acquire("chapter.tex");
    await mount(_fixture, <Surface lease={root} />);
    await settle(20);
    const before = visual.props!;
    const edit = (from: string, to: string) => {
      const props = visual.props!;
      const result = replaceVisualText(props.source, from, to);
      if (!result.accepted) throw new Error(result.reason);
      // As Visual does before retiring typing or on exit, before the React echo.
      props.projectRecovery.checkpoint(result.snapshot);
      expect(flushVisualDraft(KEY)).toBe(true);
      return result.snapshot.source;
    };
    await act(async () => {
      edit("Intro.", "Root edit.");
    });
    const first = localStorage.getItem(SLOT)!;
    expect(first).toContain("Root edit.");
    expect(first).not.toContain("Unchanged.");
    let edited = "";
    await act(async () => {
      edited = edit("Chapter.", "Second edit.");
    });
    const second = localStorage.getItem(SLOT)!;
    expect(second).not.toContain("Unchanged.");
    expect(writes).toBe(0);
    const reload = (value: string) => {
      const key = KEY + "-reload";
      localStorage.setItem("scient:latex-visual-draft:source:" + key, value);
      return readStartupRecovery(key, { source: before.source, project: before.projectRecovery })
        .recovery;
    };
    expect(reload(first)?.source).toBe(before.source.replace("Intro.", "Root edit."));
    const recovered = reload(second)!;
    expect(recovered.source).toBe(edited);
    expect(
      canApplyRecovery(recovered, before.source, { source: before.source, singleFile: true }),
    ).toBe(false);
    // Reopen after an outside revision. Never mix that text into the recovered book.
    const stale = reload(second.replace("o1", "o2"));
    expect(stale?.source).toBeNull();
    expect(stale?.text).toContain(original.replace("Intro.", "Root edit."));
    expect(stale?.text).toContain("Second edit.");
    expect(readPersistedVisualDraft(KEY)).toMatchObject({
      files: [
        { path, source: original.replace("Intro.", "Root edit."), baseRevision: "r1" },
        { path: "chapter.tex", source: "Second edit.", baseRevision: "c1" },
      ],
    });
    for (const lease of [root, chapter]) {
      await act(async () => {
        const saving = lease.flushNow();
        await acknowledge();
        expect(await saving).toBe(true);
      });
      await settle(1);
      if (lease === root) expect(localStorage.getItem(SLOT)).toBe(second);
    }
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  it("clears a stored copy that equals a file with nothing unsaved", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set(path, { source: RECOVERED, revision: "r1" });
    localStorage.setItem(SLOT, record);
    await mount(_fixture, <Surface lease={acquire(path)} />);
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  it("reference confirmation flushes the selected file's actual session", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set(path, { source: tex("File"), revision: "r1" });
    const lease = acquire(path);
    await mount(_fixture, <Surface lease={lease} />);
    await act(() => lease.change(tex("Edited"), 0));
    let completed = false;
    let confirmation!: Promise<boolean>;
    await act(() => {
      confirmation = visual.props!.flushReferenceEdits().then((saved) => {
        completed = true;
        return saved;
      });
    });
    expect(writes).toBe(1);
    expect(completed).toBe(false);
    await act(async () => {
      await acknowledge();
      expect(await confirmation).toBe(true);
    });
    expect(completed).toBe(true);
  });

  it("assembles reference confirmation from selected and included confirmed baselines", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const manual = (body: string) =>
      `\\begin{thebibliography}{99}\n\\bibitem{known} ${body}\n\\end{thebibliography}\n`;
    disk.set(path, { source: tex("Root intro.\n\\input{chapter}"), revision: "r1" });
    disk.set("chapter.tex", { source: manual("Original entry"), revision: "c1" });
    const selected = acquire(path);
    const chapter = acquire("chapter.tex");
    await mount(_fixture, <Surface lease={selected} />);
    await act(() => chapter.change(manual("Entry A"), 0));
    expect(visual.props!.source).toContain("Entry A");
    expect(visual.props!.confirmedReferenceSource()).toContain("Original entry");
    let flushed!: Promise<boolean>;
    await act(() => {
      flushed = visual.props!.flushReferenceEdits();
    });
    await act(async () => {
      await acknowledge();
      expect(await flushed).toBe(true);
    });
    expect(visual.props!.confirmedReferenceSource()).toContain("Entry A");
    // An accepted but unconfirmed edit must never be used as publication evidence.
    await act(() => selected.change(tex("Changed root.\n\\input{chapter}"), 0));
    expect(visual.props!.confirmedReferenceSource()).toContain("Root intro.");
    await act(async () => {
      const saved = selected.flushNow();
      await acknowledge();
      expect(await saved).toBe(true);
    });
    expect(visual.props!.confirmedReferenceSource()).toContain("Changed root.");
  });

  it("confirms a saved manual reference in a writable root with a read-only TeX include", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set(path, {
      source: tex(
        "\\input{chapter}\n\\begin{thebibliography}{99}\n\\bibitem{known} Original entry\n\\end{thebibliography}",
      ),
      revision: "r1",
    });
    disk.set("chapter.tex", { source: "Read-only chapter.\n", revision: "c1", readOnly: true });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    const before = visual.props!.source;
    const next = before.replace("Original entry", "Updated entry");
    expect(before).toContain("Read-only chapter.");
    expect(visual.props!.confirmedReferenceSource()).toBe(before);
    await act(() =>
      expect(replaceVisualText(before, "Original entry", "Updated entry").accepted).toBe(true),
    );
    expect(visual.props!.confirmedReferenceSource()).toBe(before);
    let flushed!: Promise<boolean>;
    await act(() => {
      flushed = visual.props!.flushReferenceEdits();
    });
    expect(writes).toBe(1);
    await act(async () => {
      await acknowledge();
      expect(await flushed).toBe(true);
    });
    const published = visual.props!.confirmedReferenceSource();
    expect(published).toBe(next);
    expect(bibliographyChangePublished(before, next, published!, "bibitem")).toBe(true);
    expect(disk.get(path)!.source).toContain("Updated entry");
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\n");
    expect(
      vi
        .mocked(createMarkdownPersistenceTransport)
        .mock.calls.filter(
          ([target]) => target.cwd === cwd && target.relativePath === "chapter.tex",
        ),
    ).toHaveLength(0);
  });

  it("confirms a reference without saving another file's draft it does not prove it reads", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: `\input{a}` inside an import may read x/a.tex or a.tex, so neither is
    // shown, and a draft of a.tex in another tab is not the reference's to publish.
    disk.set(path, {
      source: tex(
        "\\import{x/}{b}\n\\begin{thebibliography}{99}\n\\bibitem{known} Entry\n\\end{thebibliography}",
      ).replace("\\begin{document}", "\\usepackage{import}\n\\begin{document}"),
      revision: "r1",
    });
    disk.set("x/b.tex", { source: "\\input{a}\n", revision: "b1" });
    disk.set("x/a.tex", { source: "Inner.\n", revision: "x1" });
    disk.set("a.tex", { source: "Outer.\n", revision: "a1" });
    const selected = acquire(path);
    const candidate = acquire("a.tex");
    await mount(_fixture, <Surface lease={selected} />);
    await settle(20);
    await act(() => candidate.change("Outer, edited.\n", 0));
    let flushed!: Promise<boolean>;
    await act(() => {
      flushed = visual.props!.flushReferenceEdits();
    });
    expect(await flushed).toBe(false);
    expect(writePaths).toEqual([]);
    expect(disk.get("a.tex")!.source).toBe("Outer.\n");
  });

  it("keeps it when a second view opens while the file's session still has that source unsaved", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set(path, { source: tex("File"), revision: "r1" });
    // A first view put the source into the file's session; its write has not returned.
    const first = acquire(path);
    await mount(_fixture, <Surface lease={first} />);
    await act(async () => {
      first.change(RECOVERED, first.getSnapshot().editVersion);
    });
    localStorage.setItem(SLOT, record);

    // A second view of the same file shares that session and its unsaved work.
    await mount(_fixture, <Surface lease={acquire(path)} />);
    expect(localStorage.getItem(SLOT)).toBe(record);

    // The copy goes only once the write is acknowledged.
    await settle(600);
    expect(writes).toBe(1);
    expect(localStorage.getItem(SLOT)).toBe(record);
    await act(async () => acknowledge());
    await settle(20);
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  it("keeps it when an included file returns while its session has unsaved work", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const withChapter = tex("Root intro.\n\n\\input{chapter}");
    const withoutChapter = tex("Root intro.");
    const unsaved = "Chapter text, not saved yet.\n";
    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const assembled = assembleVisualProject(
      path,
      new Map([
        [path, { contents: withChapter, revision: "r1", truncated: false }],
        ["chapter.tex", { contents: unsaved, revision: "c1", truncated: false }],
      ]),
    ).source;
    const copy = JSON.stringify({ source: assembled, baseRevision: "r1" });

    // The project shows the chapter, then the include is removed and the
    // project lets go of the chapter's session.
    const render = await mount(_fixture, <FixedSurface source={withChapter} />);
    await settle(20);
    await render(<FixedSurface source={withoutChapter} />);

    // Meanwhile another view of the chapter types into its session.
    const chapter = acquire("chapter.tex");
    await act(async () => {
      chapter.change(unsaved, chapter.getSnapshot().editVersion);
    });
    localStorage.setItem(SLOT, copy);

    // The include returns, with the chapter's work still unsaved.
    await render(<FixedSurface source={withChapter} />);
    await settle(20);
    expect(localStorage.getItem(SLOT)).toBe(copy);

    await settle(600);
    expect(writes).toBe(1);
    expect(localStorage.getItem(SLOT)).toBe(copy);
    await act(async () => acknowledge());
    await settle(20);
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  it("does not open a second saver for an included file another view already has open", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const chapter = acquire("chapter.tex");
    await mount(_fixture, <FixedSurface source={tex("Root intro.\n\n\\input{chapter}")} />);
    await settle(20);
    // One transport for the chapter: the project joined the session that was there.
    expect(
      vi
        .mocked(createMarkdownPersistenceTransport)
        .mock.calls.filter(
          ([target]) => target.cwd === cwd && target.relativePath === "chapter.tex",
        ),
    ).toHaveLength(1);
    expect(chapter.getSnapshot().draftSource).toBe("Chapter text.\n");
  });

  describe("typing at the very edge of a chapter opened through its root", () => {
    function editText(node: JSONContent, edit: (text: string) => string): boolean {
      if (node.type === "text" && node.text === "Ending.") {
        node.text = edit(node.text);
        return true;
      }
      return (node.content ?? []).some((child) => editText(child, edit));
    }

    it.for([
      ["Ending.", "append", "Ending. More."],
      ["Ending.\n", "append", "Ending. More.\n"],
      ["Ending.\r\n", "append", "Ending. More.\r\n"],
      ["Ending.", "prepend", "New Ending."],
      ["Ending.\n", "prepend", "New Ending.\n"],
      ["Ending.\r\n", "prepend", "New Ending.\r\n"],
    ] as const)("%j %s reaches the chapter's own session", async ([original, side, expected]) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const root = tex("Root intro.\n\n\\input{chapter}");
      disk.set(path, { source: root, revision: "r1" });
      disk.set("chapter.tex", { source: original, revision: "c1" });
      const chapter = acquire("chapter.tex");
      await mount(_fixture, <Surface lease={chapter} root={path} />);
      await settle(20);
      const source = visual.props!.source;
      expect(source).toContain("Ending.");
      const prepared = visual.props!.sourceSnapshot;
      const projection = projectLatexVisualDocument(source);
      const content = structuredClone(projection.content);
      if (!editText(content, (text) => (side === "append" ? `${text} More.` : `New ${text}`)))
        throw new Error("Missing fixture prose");
      const change = applyLatexVisualDocumentChange(source, projection, content);
      if (!change) throw new Error("Owned edge edit was refused");

      let accepted!: LatexVisualEditOutcome;
      await act(async () => {
        accepted = visual.props!.onEdit({ snapshot: prepared, edit: change.edit });
      });
      expect(accepted).toMatchObject({ accepted: true });
      if (!accepted.accepted) throw new Error("The edge edit was refused");
      const history = accepted;
      expect(chapter.getSnapshot().draftSource).toBe(expected);
      expect(disk.get(path)!.source).toBe(root);

      await act(async () => {
        expect(
          visual.props!.onEdit({ snapshot: history.snapshot, edit: history.inverseEdit }).accepted,
        ).toBe(true);
      });
      expect(chapter.getSnapshot().draftSource).toBe(original);
      // The same bytes again do not revive the first request: its version has passed.
      await act(async () => {
        expect(visual.props!.onEdit({ snapshot: prepared, edit: change.edit }).accepted).toBe(
          false,
        );
      });
      expect(chapter.getSnapshot().draftSource).toBe(original);
    });
  });

  it("takes each keystroke typed at a newline-free chapter end, with no error or root draft", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Root intro.\n\n\\input{chapter}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Ending.", revision: "c1" });
    const chapter = acquire("chapter.tex");
    await mount(_fixture, <Surface lease={chapter} root={path} />);
    await settle(20);
    // The reported run kept " M" and dropped "ore.": each part is its own request, from the
    // snapshot the previous one left.
    let typed = "Ending.";
    for (const keystroke of [" M", "o", "re."]) {
      const source = visual.props!.source;
      const projection = projectLatexVisualDocument(source);
      const content = structuredClone(projection.content);
      const append = (node: JSONContent): boolean => {
        if (node.type === "text" && node.text === typed) {
          node.text += keystroke;
          return true;
        }
        return (node.content ?? []).some(append);
      };
      if (!append(content)) throw new Error("Missing fixture prose");
      const change = applyLatexVisualDocumentChange(source, projection, content);
      if (!change) throw new Error("The keystroke was refused before the project saw it");
      let outcome!: LatexVisualEditOutcome;
      await act(async () => {
        outcome = visual.props!.onEdit({
          snapshot: visual.props!.sourceSnapshot,
          edit: change.edit,
        });
      });
      expect(outcome).toMatchObject({ accepted: true });
      typed += keystroke;
      expect(chapter.getSnapshot().draftSource).toBe(typed);
      expect(visual.props!.sourceError).toBeNull();
    }
    // Only the chapter changed: the root's own session holds no draft.
    expect(acquire(path).getSnapshot().draftSource).toBe(root);
    expect(disk.get(path)!.source).toBe(root);
  });

  it("assembles the project once for each accepted keystroke", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Root intro.\n\n\\input{chapter}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Ending.", revision: "c1" });
    const chapter = acquire("chapter.tex");
    await mount(_fixture, <Surface lease={chapter} root={path} />);
    await settle(20);
    const source = visual.props!.source;
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content);
    const append = (node: JSONContent): boolean => {
      if (node.type === "text" && node.text === "Ending.") {
        node.text += " More.";
        return true;
      }
      return (node.content ?? []).some(append);
    };
    if (!append(content)) throw new Error("Missing fixture prose");
    const change = applyLatexVisualDocumentChange(source, projection, content);
    if (!change) throw new Error("The keystroke was refused before the project saw it");
    vi.mocked(assembleVisualProject).mockClear();
    await act(async () => {
      visual.props!.onEdit({ snapshot: visual.props!.sourceSnapshot, edit: change.edit });
    });
    await settle(20);
    expect(chapter.getSnapshot().draftSource).toBe("Ending. More.");
    // The accepted edit assembles the result; the render that follows reuses it.
    expect(vi.mocked(assembleVisualProject)).toHaveBeenCalledTimes(1);
  });

  describe("editing an included file from the root's Visual view", () => {
    const root = tex("Root intro.\n\n\\input{chapter}");
    const edited = (from: string, to: string) => visual.props!.source.replace(from, to);
    let rootEdits: ReturnType<typeof vi.fn<() => boolean>>;

    async function _setupFixture2(_fixture: _Fixture) {
      disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
      rootEdits = vi.fn(() => true);
      await mount(_fixture, <FixedSurface source={root} onEdit={rootEdits} />);
      await settle(20);
      expect(visual.props!.source).toContain("Chapter text.");
    }

    it("refuses a root declaration plus chapter edit before changing either file", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      const chapter = acquire("chapter.tex");
      const before = visual.props!.source;
      const snapshot = visual.props!.sourceSnapshot;
      const chapterAt = before.indexOf("Chapter text.");
      const rootAt = root.indexOf("\\begin{document}");
      await act(async () => {
        expect(
          visual.props!.onEdit({
            snapshot,
            edit: {
              source: before,
              patches: [
                {
                  start: chapterAt,
                  end: chapterAt + "Chapter text.".length,
                  expected: "Chapter text.",
                  replacement: "Chapter text, edited.",
                },
              ],
              root: {
                source: root,
                patches: [
                  {
                    start: rootAt,
                    end: rootAt,
                    expected: "",
                    replacement: "\\usepackage{amsmath}\n",
                  },
                ],
              },
            },
          }).accepted,
        ).toBe(false);
      });
      expect(rootEdits).not.toHaveBeenCalled();
      expect(chapter.getSnapshot().draftSource).toBe("Chapter text.\n");
      expect(visual.props!.source).toBe(before);
      expect(writes).toBe(0);
    });

    it("keeps a refused quiet edit out of the project's error state", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      // A typed prefix's conversion of a paragraph that continues into the chapter.
      const root = tex("Alpha \\input{chapter}");
      disk.set("chapter.tex", { source: "Beta.", revision: "c1" });
      rootEdits = vi.fn(() => true);
      await mount(_fixture, <FixedSurface source={root} onEdit={rootEdits} />);
      await settle(20);
      const chapter = acquire("chapter.tex");
      const source = visual.props!.source;
      const from = source.indexOf("Alpha");
      const to = source.indexOf("Beta.") + "Beta.".length;
      expect(visual.props!.resolveSourceOwner!(source, from, to)).toBeNull();
      const edit = latexBlockReplacement(source, from, to, `\\section{${source.slice(from, to)}}`);
      await act(async () => {
        expect(
          visual.props!.onEdit({ snapshot: visual.props!.sourceSnapshot, edit, quiet: true })
            .accepted,
        ).toBe(false);
      });
      expect(visual.props!.sourceError).toBeNull();
      expect(rootEdits).not.toHaveBeenCalled();
      expect(chapter.getSnapshot().draftSource).toBe("Beta.");
      expect(visual.props!.source).toBe(source);
      // The same edit asked for directly is still reported.
      await act(async () => {
        expect(
          visual.props!.onEdit({ snapshot: visual.props!.sourceSnapshot, edit }).accepted,
        ).toBe(false);
      });
      expect(visual.props!.sourceError).toContain("included-file boundaries");
    });

    it("refuses one formatting range across two copies of a chapter, and takes it within one", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const root = tex("\\input{chapter}\n\n\\input{chapter}");
      disk.set("chapter.tex", { source: "Alpha.\n\nBeta.", revision: "c1" });
      rootEdits = vi.fn(() => true);
      await mount(_fixture, <FixedSurface source={root} onEdit={rootEdits} />);
      await settle(20);
      const chapter = acquire("chapter.tex");
      const source = visual.props!.source;
      const wrap = (from: number, to: number) =>
        latexBlockReplacement(
          source,
          from,
          to,
          `\\begin{flushleft}\n${source.slice(from, to)}\n\\end{flushleft}`,
        );
      // From the first Beta to the second Alpha: one file, two occurrences.
      const firstBeta = source.indexOf("Beta.");
      const secondAlpha = source.indexOf("Alpha.", firstBeta);
      const across = { from: firstBeta, to: secondAlpha + "Alpha.".length };
      expect(visual.props!.resolveSourceOwner!(source, across.from, across.to)).toBeNull();
      await act(async () => {
        expect(
          visual.props!.onEdit({
            snapshot: visual.props!.sourceSnapshot,
            edit: wrap(across.from, across.to),
            quiet: true,
          }).accepted,
        ).toBe(false);
      });
      expect(chapter.getSnapshot().draftSource).toBe("Alpha.\n\nBeta.");
      expect(visual.props!.sourceError).toBeNull();

      const within = { from: firstBeta, to: firstBeta + "Beta.".length };
      expect(visual.props!.resolveSourceOwner!(source, within.from, within.to)).toMatchObject({
        path: "chapter.tex",
        from: "Alpha.\n\n".length,
        to: "Alpha.\n\nBeta.".length,
      });
      await act(async () => {
        expect(
          visual.props!.onEdit({
            snapshot: visual.props!.sourceSnapshot,
            edit: wrap(within.from, within.to),
          }).accepted,
        ).toBe(true);
      });
      expect(chapter.getSnapshot().draftSource).toBe(
        "Alpha.\n\n\\begin{flushleft}\nBeta.\n\\end{flushleft}",
      );
      expect(rootEdits).not.toHaveBeenCalled();
    });

    it("keeps the project's recovery copy until that file's save lands", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      // The Visual editor stores its copy when an edit is accepted; the project
      // must not retire it in the same update, before the session reports pending.
      let accepted = false;
      const previousSourceKey = projectState.current.sourceKey;
      await act(async () => {
        const next = edited("Chapter text.", "Chapter text, edited.");
        accepted = replaceVisualText(
          visual.props!.source,
          "Chapter text.",
          "Chapter text, edited.",
        ).accepted;
        localStorage.setItem(SLOT, JSON.stringify({ source: next, baseRevision: "r1" }));
      });
      expect(accepted).toBe(true);
      expect(projectState.current.sourceKey).not.toBe(previousSourceKey);
      expect(localStorage.getItem(SLOT)).not.toBeNull();
      await settle(600);
      expect(writes).toBe(1);
      expect(localStorage.getItem(SLOT)).not.toBeNull();
      await act(async () => acknowledge());
      await settle(20);
      expect(localStorage.getItem(SLOT)).toBeNull();
    });

    it("refuses an edit made on text another view has since changed", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      const chapter = acquire("chapter.tex");
      const stale = visual.props!.source;
      // The same tick: the project has not rendered the other view's edit yet.
      let accepted = true;
      await act(async () => {
        chapter.change("Chapter text, from its own tab.\n", chapter.getSnapshot().editVersion);
        accepted = replaceVisualText(stale, "Chapter text.", "Visual.").accepted;
      });
      expect(accepted).toBe(false);
      expect(chapter.getSnapshot().draftSource).toBe("Chapter text, from its own tab.\n");
    });
  });

  it("opens around a chapter that is not there and a file of the TeX distribution", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe and the lab manual's `\input epsf`: TeX's own epsf.tex is not a file
    // of the project. Both commands stay in place; the rest of the document opens.
    const root = tex("\\input epsf\nBefore.\n\n\\input{gone}\n\n\\input{chapter}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Chapter.\n", revision: "c1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    expect(visual.props?.source).toBe(root.replace("\\input{chapter}", "Chapter.\n"));
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
  });

  it("lets a clean chapter deleted on disk go and keeps the rest editable", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: a chapter is there, then deleted, then back.
    const root = tex("Before.\n\n\\input{a}\n\n\\input{b}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: "Chapter.\n", revision: "a1" });
    disk.set("a", { source: "Bare.\n", revision: "x1" });
    disk.set("b.tex", { source: "Second.\n", revision: "b1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    const changed = async (change: () => void) =>
      await act(async () => {
        change();
        diskChanges.version += 1;
        for (const listener of diskChanges.listeners) listener();
      });
    expect(visual.props?.source).toContain("Chapter.");
    // Deleted: the next file TeX tries is read; the rest stays editable.
    await changed(() => disk.delete("a.tex"));
    expect(visual.props?.source).not.toContain("Chapter.");
    expect(visual.props?.source).toContain("Bare.");
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
    await act(async () => {
      expect(replaceVisualText(visual.props!.source, "Second.", "Edited.").accepted).toBe(true);
    });
    // With no file left, the command stays in place.
    await changed(() => disk.delete("a"));
    expect(visual.props?.source).toContain("\\input{a}");
    expect(visual.props?.disabled).toBe(false);
    // Back again, it is read again and opens a session of its own.
    await changed(() => disk.set("a.tex", { source: "Restored.\n", revision: "a2" }));
    expect(visual.props?.source).toContain("Restored.");
    await act(async () => {
      expect(replaceVisualText(visual.props!.source, "Restored.", "Again.").accepted).toBe(true);
    });
  });

  it("opens no session for a chapter past the text limit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("\\input{a}\n\n\\input{b}\n\n\\input{c}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: `${"x".repeat(3_990_000)}\n`, revision: "a1" });
    disk.set("b.tex", { source: "Too much.\n".repeat(2_000), revision: "b1" });
    disk.set("c.tex", { source: "Small.\n", revision: "c1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    expect(visual.props?.source).toContain("\\input{b}");
    expect(visual.props?.disabled).toBe(false);
    // A session no one holds is let go after a while; the shown chapter's is held.
    await settle(60_001);
    const has = (file: string) =>
      markdownPersistenceRegistry.has({ environmentId, cwd, relativePath: file });
    expect(has("a.tex")).toBe(true);
    expect(has("b.tex")).toBe(false);
  });

  it("keeps a deleted chapter's unsaved text", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Before.\n\n\\input{a}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: "Chapter.\n", revision: "a1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    await act(async () => {
      expect(replaceVisualText(visual.props!.source, "Chapter.", "Draft.").accepted).toBe(true);
    });
    await act(async () => {
      disk.delete("a.tex");
      diskChanges.version += 1;
      for (const listener of diskChanges.listeners) listener();
    });
    expect(visual.props?.source).toContain("Draft.");
  });

  it("reads a package created after the document opened", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: notes.sty is not there when the document opens, then is created.
    const root =
      "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n$\\myop$\n\\end{document}";
    disk.set(path, { source: root, revision: "r1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    expect(visual.props?.sourceSnapshot.setupSource).not.toContain("\\newcommand");
    await act(async () => {
      disk.set("notes.sty", { source: "\\newcommand{\\myop}{x}\n", revision: "n1" });
      diskChanges.version += 1;
      for (const listener of diskChanges.listeners) listener();
    });
    expect(visual.props?.sourceSnapshot.setupSource).toContain("\\newcommand{\\myop}{x}");
  });

  it("opens a sibling subfile inside its root and saves an edit to it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: \subfile{a} with a.tex beside the root.
    const root = tex("Before.\n\n\\subfile{a}\n\nAfter.").replace(
      "\\begin{document}",
      "\\usepackage{subfiles}\n\\begin{document}",
    );
    const chapter =
      "\\documentclass[main]{subfiles}\n\\begin{document}\nChapter text.\n\\end{document}\n";
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: chapter, revision: "a1" });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    await settle(20);
    expect(visual.props?.source).toContain("Chapter text.");
    expect(visual.props?.source).not.toContain("\\subfile{a}");

    const source = visual.props!.source;
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content);
    const edit = (node: JSONContent): boolean => {
      if (node.type === "text" && node.text === "Chapter text.") {
        node.text = "Chapter words.";
        return true;
      }
      return (node.content ?? []).some(edit);
    };
    if (!edit(content)) throw new Error("Missing fixture prose");
    const change = applyLatexVisualDocumentChange(source, projection, content);
    if (!change) throw new Error("The edit was refused before the project saw it");
    let outcome!: LatexVisualEditOutcome;
    await act(async () => {
      outcome = visual.props!.onEdit({ snapshot: visual.props!.sourceSnapshot, edit: change.edit });
    });
    expect(outcome).toMatchObject({ accepted: true });
    expect(acquire("a.tex").getSnapshot().draftSource).toBe(
      chapter.replace("Chapter text.", "Chapter words."),
    );
    expect(selected.getSnapshot().draftSource).toBe(root);
  });

  it("opens a chapter no document is found for on its own, its includes in place", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // Two documents include the chapter, with different preambles: no root is chosen. TeX's
    // directory is not known, so \input{other} could be either file.
    const chapter = "\\section{Sequences}\nA sequence.\n\n\\input{other}\n";
    disk.set("chapters/seq.tex", { source: chapter, revision: "s1" });
    disk.set("chapters/other.tex", { source: "Near.\n", revision: "o1" });
    disk.set("other.tex", { source: "Far.\n", revision: "o2" });
    const selected = acquire("chapters/seq.tex");
    await mount(_fixture, <Surface lease={selected} root={null} />);
    await settle(20);
    expect(visual.props?.source).toBe(chapter);
    expect(visual.props?.disabled).toBe(false);

    const source = visual.props!.source;
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content);
    const edit = (node: JSONContent): boolean => {
      if (node.type === "text" && node.text === "A sequence.") {
        node.text = "A real sequence.";
        return true;
      }
      return (node.content ?? []).some(edit);
    };
    if (!edit(content)) throw new Error("Missing fixture prose");
    const change = applyLatexVisualDocumentChange(source, projection, content);
    if (!change) throw new Error("The edit was refused before the project saw it");
    let outcome!: LatexVisualEditOutcome;
    await act(async () => {
      outcome = visual.props!.onEdit({ snapshot: visual.props!.sourceSnapshot, edit: change.edit });
    });
    expect(outcome).toMatchObject({ accepted: true });
    expect(selected.getSnapshot().draftSource).toBe(
      chapter.replace("A sequence.", "A real sequence."),
    );
  });

  it("opens around a chapter it may not read, never reading another file in its place", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // TeX would read locked.tex, not the bare `locked` it tries after a missing one.
    const root = tex("Before.\n\n\\input{locked}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("locked.tex", { source: "Locked.\n", revision: "l1" });
    disk.set("locked", { source: "Elsewhere.\n", revision: "e1" });
    denied.add("locked.tex");
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    await settle(20);
    expect(visual.props?.source).toBe(root);
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
  });

  it("keeps the includes in place when a package of the document may not be read", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: the package may set a search path, so `\input{a}` may not be a.tex.
    const root = tex("Before.\n\n\\input{a}").replace(
      "\\begin{document}",
      "\\usepackage{notes}\n\\begin{document}",
    );
    disk.set(path, { source: root, revision: "r1" });
    disk.set("notes.sty", { source: "\\def\\input@path{{shared/}}\n", revision: "n1" });
    disk.set("a.tex", { source: "Wrong.\n", revision: "a1" });
    disk.set("shared/a.tex", { source: "Right.\n", revision: "s1" });
    denied.add("notes.sty");
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    await settle(20);
    expect(visual.props?.source).toContain("\\input{a}");
    expect(visual.props?.source).not.toMatch(/Wrong\.|Right\./u);
  });

  it("opens a file on its own when the document chosen for it never reaches it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: a bare `\input a` in skipped text named main.tex as the document.
    disk.set(path, { source: tex("Other book.\n\\iffalse\n\\input a\n\\fi"), revision: "r1" });
    disk.set("a.tex", { source: "My chapter.\n", revision: "a1" });
    const selected = acquire("a.tex");
    await mount(_fixture, <Surface lease={selected} root={path} />);
    await settle(20);
    expect(visual.props?.source).toBe("My chapter.\n");
    expect(visual.props?.disabled).toBe(false);
  });

  it("still saves and builds after an include is removed", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const render = await mount(
      _fixture,
      <FixedSurface source={tex("Root intro.\n\n\\input{chapter}")} />,
    );
    await settle(20);
    expect(await saveProject.current!()).toBe(true);
    await render(<FixedSurface source={tex("Root intro.")} />);
    await settle(20);
    // The project keeps the chapter's last text, not a session it has let go of.
    expect(await saveProject.current!()).toBe(true);
  });

  it("shows an included file of another kind without taking over its saving", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    disk.set("data.txt", { source: "Plain data.\n", revision: "d1" });
    await mount(_fixture, <FixedSurface source={tex("Root intro.\n\n\\input{data.txt}")} />);
    await settle(20);
    expect(visual.props!.source).toContain("Plain data.");
    // Text its own editor has not saved yet is not part of this document.
    optimistic.set("data.txt", "Typed elsewhere, unsaved.\n");
    await act(
      async () =>
        await _fixture.root0[0]!.rerender(
          <FixedSurface source={tex("Root intro.\n\n\\input{data.txt}")} />,
        ),
    );
    expect(visual.props!.source).toContain("Plain data.");
    expect(visual.props!.source).not.toContain("Typed elsewhere");
    // No session: opened on its own, the file is saved by the generic editor alone.
    expect(
      vi
        .mocked(createMarkdownPersistenceTransport)
        .mock.calls.filter(([target]) => target.cwd === cwd && target.relativePath === "data.txt"),
    ).toHaveLength(0);
    let accepted = true;
    await act(async () => {
      accepted = replaceVisualText(visual.props!.source, "Plain data.", "Edited data.").accepted;
    });
    expect(accepted).toBe(false);
    expect(disk.get("data.txt")!.source).toBe("Plain data.\n");
  });

  it("updates repeated appearances from one native edit and undoes exact bytes before rendering", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Root intro.\n\n\\input{chapter}\n\\input{chapter}");
    const original = "Before \\textit{original} after.\r\n";
    disk.set("chapter.tex", { source: original, revision: "c1" });
    await mount(_fixture, <FixedSurface source={root} />);
    const chapter = acquire("chapter.tex");
    const before = visual.props!.source;
    await act(async () => {
      const first = replaceVisualText(before, "original", "edited");
      expect(first.accepted).toBe(true);
      if (!first.accepted) throw new Error("Owned fixture edit refused");
      expect(first.snapshot.source).toBe(before.replaceAll("original", "edited"));
      expect(chapter.getSnapshot().draftSource).toBe(original.replace("original", "edited"));
      expect(
        visual.props!.onEdit({ snapshot: first.snapshot, edit: first.inverseEdit }).accepted,
      ).toBe(true);
    });
    expect(chapter.getSnapshot().draftSource).toBe(original);
    expect(visual.props!.source).toBe(before);
    expect(writes).toBe(0);
  });

  it("edits a raw included block at native offsets without rewriting root or neighboring source", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Root intro.\n\n\\input{chapter}");
    const original = "% keep 😀 comment\r\n\\unknown{original}\r\n";
    disk.set("chapter.tex", { source: original, revision: "c1" });
    await mount(_fixture, <FixedSurface source={root} />);
    const chapter = acquire("chapter.tex");
    await act(async () => {
      expect(
        replaceVisualText(visual.props!.source, "\\unknown{original}", "\\unknown{edited}")
          .accepted,
      ).toBe(true);
    });
    expect(chapter.getSnapshot().draftSource).toBe(original.replace("original", "edited"));
    expect(visual.props!.source).toBe(
      root.replace("\\input{chapter}", original.replace("original", "edited")),
    );
  });

  it("edits native root declarations with a read-only include and restores exact source on undo", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const root = tex("Root intro.\n\n\\input{chapter}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Read-only chapter.\n", revision: "c1", readOnly: true });
    const selected = acquire(path);
    await mount(_fixture, <Surface lease={selected} />);
    const snapshot = visual.props!.sourceSnapshot;
    const at = root.indexOf("\\begin{document}");
    await act(async () => {
      const first = visual.props!.onEdit({
        snapshot,
        edit: {
          source: snapshot.source,
          patches: [],
          root: {
            source: root,
            patches: [{ start: at, end: at, expected: "", replacement: "\\usepackage{xcolor}\n" }],
          },
        },
      });
      expect(first.accepted).toBe(true);
      if (!first.accepted) throw new Error("Owned root fixture edit refused");
      expect(selected.getSnapshot().draftSource).toBe(
        root.replace("\\begin{document}", "\\usepackage{xcolor}\n\\begin{document}"),
      );
      expect(
        visual.props!.onEdit({ snapshot: first.snapshot, edit: first.inverseEdit }).accepted,
      ).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(root);
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\n");
    expect(writes).toBe(0);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    containers: undefined! as HTMLDivElement[],
    stack,
    cleanup,
    root0: undefined! as Screen[],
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
