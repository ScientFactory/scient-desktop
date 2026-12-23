import { MissingFileNotice } from "~/scient/fileSurfaces/FileNotice";
import { act, render } from "../../../test/render";
import "../../index.css";

import { RegistryContext } from "@effect/atom-react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { EditStateManager, type Editor } from "@pierre/diffs/edit";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import {
  ProjectReadFileError,
  ProjectWriteFileError,
  ThreadId,
  WS_METHODS,
  type ProjectReadFileInput,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";

const runtime = vi.hoisted(() => ({
  editor: null as Editor<"file", unknown, undefined> | null,
  write:
    vi.fn<
      (request: {
        input: ProjectWriteFileInput;
      }) => Promise<AsyncResult.AsyncResult<ProjectWriteFileResult, unknown>>
    >(),
}));
vi.mock("@pierre/diffs/react", async (original) => {
  const actual = await original<typeof import("@pierre/diffs/react")>();
  return {
    ...actual,
    File: function <LAnnotation, Caret>(
      props: React.ComponentProps<typeof actual.File<LAnnotation, Caret>>,
    ) {
      return (
        <actual.File
          {...props}
          editorOptions={{
            ...props.editorOptions,
            onAttach: (editor, instance) => {
              props.editorOptions?.onAttach?.(editor, instance);
              runtime.editor = editor as unknown as typeof runtime.editor;
            },
          }}
        />
      );
    },
  };
});
// Reads go over the app's own query and socket client; only the socket is fake.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));
const write = (request: { input: ProjectWriteFileInput }) => runtime.write(request);
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => write) as never,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: (() => ({ canReadFiles: true, isPending: false, error: null })) as never,
}));

import { EditableFileSurface } from "./FilePreviewPanel";
import { clearProjectFileQueryData, getProjectFileQueryAtom } from "./projectFilesQueryState";
import {
  clearWorkspaceFileSessionsForTests,
  useFileSaveCoordinator,
  workspaceFileSessionFlush,
} from "~/scient/files/useFileSaveCoordinator";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useWorkspaceFileRefresh } from "~/scient/fileSurfaces/useWorkspaceFileRefresh";
import { filesWithNoticeWithoutChoice } from "~/scient/fileSurfaces/fileNoticeWithoutChoice";
import { ScientFileFreshnessNotices } from "~/scient/fileSurfaces/ScientFileFreshnessControls";
import { projectEnvironment } from "~/state/projects";
import { indexedDbMarkdownDrafts } from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";

/** What is on disk: text, bytes that are not UTF-8, or nothing. Revisions come from the bytes. */
type Disk = { readonly text: true; readonly contents: string } | { readonly text: false } | null;
const revisionOf = (disk: Disk) =>
  disk === null
    ? null
    : disk.text
      ? `sha256:${bytesToHex(sha256(new TextEncoder().encode(disk.contents)))}`
      : "bytes:latin1";
const text = (contents: string): Disk => ({ text: true, contents });
const latin1: Disk = { text: false };

let files = 0;

/**
 * The panel's composition over the app's file query: the refresh hook, the panel's own save
 * coordinator, its notice, a header reload, and the editor, which a file read as not UTF-8
 * replaces with the attachment preview. Reads answer from the fake disk and can be held back.
 */
async function setup() {
  files += 1;
  const target = {
    environmentId: ENVIRONMENT_ID,
    cwd: "/workspace/render",
    relativePath: `notes-${files}.txt`,
  };
  EditStateManager.clearAll();
  runtime.editor = null;
  runtime.write.mockReset();
  let disk: Disk = text("base");
  let readsFail = false;
  let writable = true;
  let dropReply = false;
  let unreachableNext = false;
  let held: Array<() => void> | null = null;
  let heldWrites: Array<() => void> | null = null;
  let heldJournal: Array<() => void> | null = null;
  let failedReads = 0;
  const delivered = new Map<string, string>();
  const stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([]));
  // A read sees the disk when it starts, and answers when it is let go.
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, (input: ProjectReadFileInput) => {
      const seen = disk;
      const failing = readsFail;
      return Effect.promise(() =>
        held === null ? Promise.resolve() : new Promise<void>((go) => held!.push(go)),
      ).pipe(
        Effect.flatMap(() =>
          failing
            ? Effect.suspend(() => {
                failedReads += 1;
                return Effect.fail(
                  new ProjectReadFileError({ ...input, failure: "operation_failed" }),
                );
              })
            : seen === null
              ? Effect.fail(
                  new ProjectReadFileError({
                    ...input,
                    failure: "operation_failed",
                    reason: "not_found",
                    osErrorCode: "ENOENT",
                    currentMissing: true,
                  }),
                )
              : seen.text
                ? Effect.succeed({
                    relativePath: input.relativePath,
                    contents: seen.contents,
                    revision: revisionOf(seen)!,
                    byteLength: seen.contents.length,
                    truncated: false,
                  })
                : Effect.fail(new ProjectReadFileError({ ...input, failure: "binary_file" })),
        ),
      );
    }),
  );
  stack.defer(async () => {
    clearWorkspaceFileSessionsForTests();
    const key = projectFileOperationKey(target);
    const copy = await indexedDbMarkdownDrafts.read(key);
    if (copy) await indexedDbMarkdownDrafts.replace(key, copy.token, undefined);
    EditStateManager.clearAll();
  });
  stack.use(
    vi
      .spyOn(projectEnvironment, "fileChanges")
      .mockReturnValue(Atom.make(AsyncResult.initial(false))),
  );
  // The journal as the app writes it, except that its writes can be held.
  const replaceJournal = indexedDbMarkdownDrafts.replace.bind(indexedDbMarkdownDrafts);
  stack.use(
    vi.spyOn(indexedDbMarkdownDrafts, "replace").mockImplementation(async (...args) => {
      if (heldJournal !== null) {
        const go = Promise.withResolvers<void>();
        heldJournal.push(go.resolve);
        await go.promise;
      }
      return replaceJournal(...args);
    }),
  );
  runtime.write.mockImplementation(async ({ input }) => {
    const reachable = !unreachableNext;
    unreachableNext = false;
    // A held reply is answered when it is let go, against the disk as it is then.
    if (heldWrites !== null) {
      const reply = Promise.withResolvers<void>();
      heldWrites.push(reply.resolve);
      await reply.promise;
    }
    // A request that never reached the server, as when the connection dropped.
    if (!reachable)
      return AsyncResult.failure(
        Cause.fail(new ConnectionTransientError({ reason: "transport", detail: "closed 1006" })),
      );
    // A request already carried out answers as it did, as the server's mutation receipts do.
    const receipt = input.mutationId === undefined ? undefined : delivered.get(input.mutationId);
    if (receipt !== undefined)
      return AsyncResult.success({ relativePath: target.relativePath, revision: receipt });
    // As the server: a create finds the name taken, a guarded save finds the file gone.
    if (input.createOnly === true && disk !== null)
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "path_exists",
            publicationOutcome: "unchanged",
          }),
        ),
      );
    if (input.createOnly !== true && disk === null)
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "target_changed",
            publicationOutcome: "unchanged",
          }),
        ),
      );
    if (input.createOnly !== true && input.expectedRevision !== revisionOf(disk))
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "revision_conflict",
            currentRevision: revisionOf(disk)!,
            publicationOutcome: "unchanged",
          }),
        ),
      );
    if (disk !== null && !disk.text)
      return AsyncResult.failure(
        Cause.fail(new ProjectWriteFileError({ ...target, failure: "binary_file" })),
      );
    if (!writable)
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "operation_failed",
            reason: "permission_denied",
            osErrorCode: "EACCES",
            publicationOutcome: "unchanged",
          }),
        ),
      );
    disk = text(input.contents);
    if (input.mutationId !== undefined) delivered.set(input.mutationId, revisionOf(disk)!);
    if (dropReply) {
      dropReply = false;
      return AsyncResult.failure(
        Cause.fail(new ConnectionTransientError({ reason: "transport", detail: "closed 1006" })),
      );
    }
    return AsyncResult.success({ relativePath: target.relativePath, revision: revisionOf(disk)! });
  });

  let remount!: () => void;
  function Panel() {
    const [dirty, setDirty] = useState(false);
    const [theme, setTheme] = useState(0);
    remount = () => setTheme((current) => current + 1);
    const refresh = useWorkspaceFileRefresh({
      ...target,
      loadAsText: true,
      sourcePending: dirty,
      workspaceMutationId: null,
    });
    const { file, editBase } = refresh;
    const handlers = {
      onPendingChange: (_path: string, value: boolean) => setDirty(value),
      onSaveFailure: refresh.handleSaveFailure,
      onSaveConfirmed: refresh.handleSaveConfirmed,
      onSaveResolutionApplied: refresh.handleSaveResolutionApplied,
      saveResolution: refresh.saveResolution,
    };
    const saving = useFileSaveCoordinator({
      ...target,
      // As the panel: a missing file keeps its save session, so its kept text can come back.
      enabled: editBase !== null || file.failureReason === "not_found",
      revision: editBase?.revision ?? "",
      initialSource: editBase?.contents ?? "",
      ...handlers,
      onSaveRefusalRestored: refresh.handleSaveRefusalRestored,
      readableRevision: refresh.readableRevision,
      readMissing: file.failureReason === "not_found",
    });
    return (
      <>
        <output>{dirty ? "Unsaved" : "Saved"}</output>
        <button type="button" onClick={refresh.requestManualReload}>
          Reload file
        </button>
        {saving.currentMissing &&
        (file.failureReason === "not_found" || (!file.error && !refresh.reloadNotice)) &&
        !refresh.saveError?.attention ? (
          <MissingFileNotice
            disabled={file.data === null}
            onRecreate={() => saving.recreateMissingCurrent(file.data!.contents)}
          />
        ) : (
          <ScientFileFreshnessNotices
            relativePath={target.relativePath}
            notice={refresh.reloadNotice}
            readError={file.error}
            onRetryRead={refresh.retryRead}
            getDraftSource={saving.getDraftSource}
            saveError={refresh.saveError}
            saveRetryReady={refresh.saveRetryReady}
            hasFallbackData
            onCancel={refresh.cancelReloadNotice}
            onReload={refresh.requestManualReload}
            onRequestOverwrite={refresh.requestOverwrite}
            onRetrySave={refresh.requestRetrySave}
            onResolve={refresh.resolveReloadNotice}
          />
        )}
        {refresh.previewBinary ? (
          <p>Couldn't open this file</p>
        ) : file.data !== null && editBase !== null ? (
          <EditableFileSurface
            key={theme}
            {...target}
            composerDraftTarget={{
              environmentId: target.environmentId,
              threadId: ThreadId.make("o"),
            }}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
            {...handlers}
            contents={file.data.contents}
            initialSource={editBase.contents}
            revision={editBase.revision}
          />
        ) : null}
      </>
    );
  }
  const mount = async () => {
    const mounted = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Panel />
      </RegistryContext.Provider>,
      { router: false },
    );
    mounted.container.style.cssText = "display:flex;flex-direction:column;width:800px;height:500px";
    return mounted;
  };
  let screen = await mount();
  stack.defer(() => screen[Symbol.asyncDispose]());
  await vi.waitFor(() => expect(runtime.editor?.getText()).toBe("base"), { timeout: 10_000 });
  const button = (name: string) =>
    [
      ...(
        document.querySelector('[data-slot="popover-popup"]') ?? screen.container
      ).querySelectorAll("button"),
    ].find((entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === name) ??
    null;
  const enabled = (name: string) => button(name) !== null && !button(name)!.disabled;
  /** A read, as the file watcher asks for one. */
  const read = () =>
    act(() =>
      appAtomRegistry.refresh(
        getProjectFileQueryAtom(target.environmentId, target.cwd, target.relativePath),
      ),
    );
  return {
    get screen() {
      return screen;
    },
    button,
    enabled,
    visible: (phrase: string) => screen.container.textContent?.includes(phrase) ?? false,
    click: async (name: string) => {
      expect(enabled(name), name).toBe(true);
      await act(async () => button(name)!.click());
    },
    /** Clicks `name` when it is there and enabled, as a person trying it would. */
    tryClick: async (name: string) => {
      if (enabled(name)) await act(async () => button(name)!.click());
    },
    type: (added: string) =>
      act(() => {
        const end = runtime.editor!.getText().length;
        runtime.editor!.applyEdits([
          {
            range: { start: { line: 0, character: end }, end: { line: 0, character: end } },
            newText: added,
          },
        ]);
      }),
    read,
    /** Changes the file from outside; the watcher's read follows unless `withRead` is false. */
    outside: async (next: Disk, withRead = true) => {
      disk = next;
      if (withRead) await read();
    },
    flush: () => act(() => workspaceFileSessionFlush.flushWhere(() => true)),
    /** The folder flush an agent turn starting in this folder asks for, not waited on. */
    startFlush: () =>
      act(() => {
        void workspaceFileSessionFlush.flushWhere(() => true);
      }),
    keptDraft: async () =>
      (await indexedDbMarkdownDrafts.read(projectFileOperationKey(target)))?.draftSource,
    /** The app quits and starts again: only the kept draft and the disk remain. */
    restart: async () => {
      await screen[Symbol.asyncDispose]();
      clearWorkspaceFileSessionsForTests();
      clearProjectFileQueryData(target.environmentId, target.cwd, target.relativePath);
      EditStateManager.clearAll();
      runtime.editor = null;
      screen = await mount();
      await vi.waitFor(() => expect(runtime.editor).not.toBeNull(), { timeout: 10_000 });
    },
    /** Closes the file's only view. Its save session and the app's file cache stay. */
    close: async () => {
      await screen[Symbol.asyncDispose]();
      runtime.editor = null;
    },
    /** Opens the file again in a new view. */
    reopen: async () => {
      screen = await mount();
      await vi.waitFor(() => expect(runtime.editor).not.toBeNull(), { timeout: 10_000 });
    },
    remount: async () => {
      const before = runtime.editor;
      await act(() => remount());
      await vi.waitFor(() => expect(runtime.editor).not.toBe(before));
    },
    holdReads: () => (held = []),
    releaseReads: async () => {
      const waiting = held ?? [];
      held = null;
      await act(async () => {
        for (const go of waiting) go();
      });
    },
    setReadsFail: (value: boolean) => (readsFail = value),
    get failedReads() {
      return failedReads;
    },
    /** Write requests are still sent and recorded, but their replies wait for `releaseWrites`. */
    holdWrites: () => (heldWrites = []),
    releaseWrites: async () => {
      const waiting = heldWrites ?? [];
      heldWrites = null;
      await act(async () => {
        for (const go of waiting) go();
      });
    },
    /** From now on journal writes, such as the one a save makes after its reply, wait. */
    holdJournal: () => (heldJournal = []),
    get journalWritesWaiting() {
      return heldJournal?.length ?? 0;
    },
    releaseJournal: async () => {
      const waiting = heldJournal ?? [];
      heldJournal = null;
      await act(async () => {
        for (const go of waiting) go();
      });
    },
    setWritable: (value: boolean) => (writable = value),
    dropNextReply: () => (dropReply = true),
    /** The next write request fails for a transient reason without reaching the file. */
    failNextUnreached: () => (unreachableNext = true),
    get disk() {
      return disk;
    },
    /** Every write request, as sent. */
    get requests() {
      return runtime.write.mock.calls.map(([request]) => request.input);
    },
    get editorText() {
      return runtime.editor?.getText() ?? null;
    },
    get pending() {
      return screen.container.querySelector("output")?.textContent === "Unsaved";
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

const notice = "File changed on disk";
const unreadable = "Can’t read file. Edits unsaved.";
const failedSave = "Couldn’t save";

/** Types, and a save meets an outside change that a read already showed. */
async function conflicted() {
  const fixture = await setup();
  await fixture.type(" mine");
  await fixture.outside(text("outside"));
  await fixture.flush();
  await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
  return fixture;
}

/** An edit on r0, a read of r1 while the draft shows, then r2 on disk and a save that conflicts. */
async function conflictedOn(second: "held" | "failed") {
  const fixture = await setup();
  await fixture.type(" mine");
  await fixture.outside(text("first"));
  if (second === "held") fixture.holdReads();
  else fixture.setReadsFail(true);
  await fixture.outside(text("second"), false);
  await fixture.flush();
  await vi.waitFor(() => expect(fixture.visible(notice) || fixture.visible(unreadable)).toBe(true));
  return fixture;
}

/** The reviewer's first two steps: the requested read fails, the next one is held. */
async function heldAfterFailedRead() {
  const fixture = await conflictedOn("failed");
  await vi.waitFor(() => expect(fixture.failedReads).toBeGreaterThan(0));
  fixture.setReadsFail(false);
  fixture.holdReads();
  await fixture.read();
  return fixture;
}

async function savesWithTwoClicks(fixture: Fixture, contents: string) {
  await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
  await fixture.click("Review changes");
  await fixture.click("Use my edits");
  await vi.waitFor(() => expect(fixture.disk).toEqual(text(contents)));
  await vi.waitFor(() => expect(fixture.pending).toBe(false));
  expect(fixture.visible(notice)).toBe(false);
}

describe("a conflict whose newer read is still on its way", () => {
  it("H2: waits for that read, then the two clicks save over it", async () => {
    await using fixture = await conflictedOn("held");
    expect(fixture.enabled("Review changes")).toBe(false);
    await fixture.releaseReads();
    await savesWithTwoClicks(fixture, "base mine");
    expect(fixture.requests.map((request) => request.contents)).toEqual(["base mine", "base mine"]);
  });

  it("M1: offers Reload only once the newer read can replace the draft", async () => {
    await using fixture = await conflictedOn("held");
    expect(fixture.enabled("Reload from disk")).toBe(false);
    expect(fixture.pending).toBe(true);
    await fixture.releaseReads();
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.click("Review changes");
    const comparison = document.querySelector('[data-slot="popover-popup"]');
    expect(comparison?.getAttribute("aria-modal")).not.toBe("true");
    expect(comparison?.textContent).toContain("base mine");
    expect(comparison?.textContent).toContain("second");
    await fixture.click("Use disk version");
    await vi.waitFor(() => expect(fixture.editorText).toBe("second"));
    expect(fixture.pending).toBe(false);
    expect(fixture.disk).toEqual(text("second"));
  });
});

describe("a conflict whose requested read failed", () => {
  it("accepts a returning file identical to the draft without another write", async () => {
    await using fixture = await conflicted();
    await fixture.outside(null);
    await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
    const writes = fixture.requests.length;
    await fixture.outside(text("base mine"));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(fixture.visible(notice)).toBe(false);
    expect(fixture.button("Recreate file")).toBeNull();
    expect(fixture.requests).toHaveLength(writes);
    // A settled draft must no longer mask the next clean watcher update.
    await fixture.outside(text("new on disk"));
    await vi.waitFor(() => expect(fixture.editorText).toBe("new on disk"));
    expect(fixture.requests).toHaveLength(writes);
    await fixture.type(" next");
    await fixture.flush();
    expect(fixture.disk).toEqual(text("new on disk next"));
  });

  it("High 1: after Cancel, a remount writes nothing over the restored file", async () => {
    await using fixture = await heldAfterFailedRead();
    await fixture.tryClick("Review changes");
    await fixture.releaseReads();
    await fixture.tryClick("Use my edits");
    await fixture.tryClick("Cancel");
    await fixture.type(" NEW");
    // The exact r1 bytes come back.
    await fixture.outside(text("first"));
    await fixture.remount();
    await vi.waitFor(() => expect(fixture.editorText).toBe("base mine NEW"));
    expect(fixture.disk).toEqual(text("first"));
    expect(fixture.pending).toBe(true);
    expect(fixture.requests.map((request) => request.contents)).toEqual(["base mine"]);
  });

  it("High 2: once the file reads again, Reload loads it and later typing saves", async () => {
    await using fixture = await heldAfterFailedRead();
    await fixture.tryClick("Review changes");
    await fixture.releaseReads();
    await fixture.tryClick("Use my edits");
    await fixture.tryClick("Cancel");
    for (let round = 0; round < 3; round += 1) {
      await fixture.tryClick("Review changes");
      await fixture.flush();
      await fixture.tryClick("Cancel");
    }
    await fixture.click("Review changes");
    await fixture.click("Use disk version");
    await vi.waitFor(() => expect(fixture.editorText).toBe("second"));
    await fixture.type(" more");
    await fixture.remount();
    await fixture.tryClick("Review changes");
    await fixture.tryClick("Use my edits");
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("second more")));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
  });

  it("D1: choices stay disabled while the file is not text, and come back when its bytes do", async () => {
    await using fixture = await conflicted();
    // The disk changes after the last good read, before the watcher can report it.
    await fixture.outside(latin1, false);
    await fixture.click("Review changes");
    await fixture.click("Use my edits");
    await vi.waitFor(() => expect(fixture.visible(unreadable)).toBe(true));
    expect(fixture.visible(notice)).toBe(false);
    expect(fixture.screen.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(fixture.enabled("Review changes")).toBe(false);
    expect(fixture.enabled("Reload from disk")).toBe(false);
    expect(fixture.disk).toEqual(latin1);
    expect(fixture.pending).toBe(true);
    // D4: leaving the file names the failed save, not the disabled choices.
    expect(filesWithNoticeWithoutChoice()).toHaveLength(1);
    // The old bytes return. This time the watcher gets there before we confirm.
    await fixture.outside(text("outside"));
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.click("Review changes");
    await fixture.outside(latin1);
    await vi.waitFor(() => expect(fixture.button("Use my edits")).toBeNull());
    expect(fixture.enabled("Reload from disk")).toBe(false);
    expect(fixture.visible("Couldn't open this file")).toBe(false);
    const writesBeforeTyping = fixture.requests.length;
    await fixture.type(" kept");
    await fixture.flush();
    expect(fixture.requests).toHaveLength(writesBeforeTyping);
    // The tester restored the file to the bytes it had before.
    await fixture.outside(text("outside"));
    await vi.waitFor(() => expect(fixture.editorText).toBe("base mine kept"));
    expect(filesWithNoticeWithoutChoice()).toHaveLength(0);
    await savesWithTwoClicks(fixture, "base mine kept");
    expect(fixture.visible(failedSave)).toBe(false);
  });

  it("keeps the choices disabled through a remount while reads fail, then saves once one works", async () => {
    await using fixture = await conflictedOn("failed");
    await vi.waitFor(() => expect(fixture.visible(unreadable)).toBe(true));
    expect(fixture.enabled("Review changes")).toBe(false);
    await fixture.remount();
    await vi.waitFor(() => expect(fixture.editorText).toBe("base mine"));
    expect(fixture.enabled("Review changes")).toBe(false);
    expect(fixture.pending).toBe(true);
    fixture.setReadsFail(false);
    await fixture.read();
    await savesWithTwoClicks(fixture, "base mine");
    expect(fixture.disk).toEqual(text("base mine"));
  });
});

describe("a conflict replayed to a remounted editor", () => {
  it("keeps the conflict actionable after cancelling a manual reload and remounting", async () => {
    await using fixture = await conflictedOn("held");
    await fixture.releaseReads();
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.click("Reload file");
    await vi.waitFor(() => expect(fixture.visible("Reload and discard edits?")).toBe(true));
    await fixture.click("Cancel");
    expect(fixture.enabled("Review changes")).toBe(true);
    await fixture.remount();
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.flush();
    await fixture.type(" NEW");
    await fixture.flush();
    await fixture.outside(text("third"));
    await fixture.flush();
    await savesWithTwoClicks(fixture, "base mine NEW");
  });
});

describe("an overwrite whose reply is lost", () => {
  it("M2: does not say nothing was overwritten, and Try again sends the same request", async () => {
    await using fixture = await conflicted();
    fixture.dropNextReply();
    await fixture.click("Review changes");
    await fixture.click("Use my edits");
    await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
    expect(fixture.visible(notice)).toBe(false);
    expect(fixture.disk).toEqual(text("base mine"));
    const lost = fixture.requests.at(-1);
    await fixture.click("Try again");
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(fixture.requests.at(-1)).toEqual(lost);
    expect(fixture.requests).toHaveLength(3);
  });
});

describe("an overwrite the server refuses (D3)", () => {
  /** A conflict, then the file is deleted from outside as Use my edits is clicked. */
  async function refusedOnDeletedFile() {
    const fixture = await conflicted();
    await fixture.click("Review changes");
    await fixture.outside(null, false);
    await fixture.click("Use my edits");
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(2));
    expect(fixture.disk).toBeNull();
    return fixture;
  }

  it("trigger A as recorded: once a read shows the file gone, its notice replaces the choices", async () => {
    await using fixture = await conflicted();
    await fixture.outside(null);
    await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
    expect(fixture.button("Review changes")).toBeNull();
    expect(fixture.button("Use my edits")).toBeNull();
    await fixture.outside(text("outside"));
    await savesWithTwoClicks(fixture, "base mine");
  });

  it("keeps the choice available when typing invalidates a pending discard", async () => {
    await using fixture = await refusedOnDeletedFile();
    // Only a file recorded as missing needs a fresh read before discard can apply.
    await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
    await fixture.outside(text("outside"));
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.click("Review changes");
    const reads = fixture.holdReads();
    await fixture.click("Use disk version");
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(fixture.editorText).toBe("base mine");
    await fixture.type(" more");
    await fixture.releaseReads();
    expect(fixture.pending).toBe(true);
    expect(fixture.editorText).toBe("base mine more");
    expect(fixture.button("Recreate file")).toBeNull();
    expect(fixture.button("Use disk version")).toBeNull();
    await savesWithTwoClicks(fixture, "base mine more");
  });

  it("trigger A: the file comes back, and the choices save over it", async () => {
    await using fixture = await refusedOnDeletedFile();
    await fixture.outside(text("outside"));
    await savesWithTwoClicks(fixture, "base mine");
  });

  it("trigger A: the file stays gone, and the text can be saved again", async () => {
    await using fixture = await refusedOnDeletedFile();
    await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
    await fixture.click("Recreate file");
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine")));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
  });

  it.each([
    ["comes back", text("outside")],
    ["stays gone", null],
  ] as const)(
    "after a restart, the kept text of a refused save whose file %s has a way forward",
    async (_case, after) => {
      await using fixture = await refusedOnDeletedFile();
      if (after !== null) {
        await fixture.outside(after);
        await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
      }
      await fixture.type(" more");
      // Restart drops the in-memory session, including any queued draft writes.
      await vi.waitFor(async () => expect(await fixture.keptDraft()).toBe("base mine more"));
      await fixture.restart();
      await vi.waitFor(() =>
        expect(fixture.editorText ?? fixture.visible("no longer on disk")).toBeTruthy(),
      );
      if (after === null) {
        await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
        await fixture.click("Recreate file");
        await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine more")));
      } else {
        await vi.waitFor(() => expect(fixture.editorText).toBe("base mine more"));
        expect(fixture.disk).toEqual(after);
        await savesWithTwoClicks(fixture, "base mine more");
      }
      await vi.waitFor(() => expect(fixture.pending).toBe(false));
    },
  );

  /** Each kind of refusal of Review changes → Use my edits; the file stays as the refusal left it. */
  const refusals = {
    "the file changed again": async () => {
      const fixture = await conflicted();
      await fixture.click("Review changes");
      await fixture.outside(text("newer"), false);
      await fixture.click("Use my edits");
      await vi.waitFor(() => expect(fixture.requests).toHaveLength(2));
      expect(fixture.disk).toEqual(text("newer"));
      return fixture;
    },
    "the file is gone": refusedOnDeletedFile,
    "the write failed": async () => {
      const fixture = await conflicted();
      fixture.setWritable(false);
      await fixture.click("Review changes");
      await fixture.click("Use my edits");
      await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
      expect(fixture.disk).toEqual(text("outside"));
      return fixture;
    },
  };
  /** The way forward a failed write offers before the choices. */
  const tryAgainIfOffered = async (fixture: Fixture) => {
    if (fixture.enabled("Try again")) await fixture.click("Try again");
  };
  /** Tries to save as a person would with what is on screen. */
  const attemptSave = async (fixture: Fixture) => {
    await tryAgainIfOffered(fixture);
    if (!fixture.enabled("Review changes")) return;
    await fixture.click("Review changes");
    await fixture.click("Use my edits");
  };
  const kinds = Object.keys(refusals) as Array<keyof typeof refusals>;

  it.each(kinds)(
    "when %s, then the file reads as other text: the choices save over it",
    async (kind) => {
      await using fixture = await refusals[kind]();
      fixture.setWritable(true);
      await fixture.outside(text("later"));
      await tryAgainIfOffered(fixture);
      await savesWithTwoClicks(fixture, "base mine");
      expect(fixture.requests.at(-1)?.expectedRevision).toBe(revisionOf(text("later")));
    },
  );

  it.each(kinds)(
    "when %s, then the file is not text: nothing is offered over it until it is text again",
    async (kind) => {
      await using fixture = await refusals[kind]();
      fixture.setWritable(true);
      await fixture.outside(latin1);
      await attemptSave(fixture);
      await vi.waitFor(() => expect(fixture.visible(unreadable)).toBe(true));
      expect(fixture.enabled("Review changes")).toBe(false);
      expect(fixture.disk).toEqual(latin1);
      expect(fixture.pending).toBe(true);
      await fixture.outside(text("later"));
      await savesWithTwoClicks(fixture, "base mine");
    },
  );

  it.each(kinds)("when %s, then the file is deleted: the text can be saved again", async (kind) => {
    await using fixture = await refusals[kind]();
    fixture.setWritable(true);
    await fixture.outside(null);
    await tryAgainIfOffered(fixture);
    await vi.waitFor(() => expect(fixture.enabled("Recreate file")).toBe(true));
    await fixture.click("Recreate file");
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine")));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
  });

  it.each([
    ["the read arrives before the click (0.5 s and later)", true],
    ["the click comes before the read (about 30 ms)", false],
  ])(
    "trigger B, %s: the newer file is never overwritten without a choice made after reading it",
    async (_order, readFirst) => {
      await using fixture = await conflicted();
      await fixture.click("Review changes");
      await fixture.outside(text("again"), readFirst);
      if (readFirst) {
        // The confirmation was for the older copy: the notice for the newer one replaces it.
        await vi.waitFor(() => expect(fixture.button("Use my edits")).toBeNull());
        expect(fixture.visible(notice)).toBe(true);
      } else {
        await fixture.click("Use my edits");
        await vi.waitFor(() => expect(fixture.requests).toHaveLength(2));
        await fixture.read();
      }
      expect(fixture.disk).toEqual(text("again"));
      await savesWithTwoClicks(fixture, "base mine");
      expect(fixture.requests.at(-1)?.expectedRevision).toBe(revisionOf(text("again")));
    },
  );
});

describe("a reload after a save the server refused without writing (#1380)", () => {
  it("drops that save: once writing works again, nothing is written over the file", async () => {
    await using fixture = await setup();
    fixture.setWritable(false);
    await fixture.type(" mine");
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
    await fixture.click("Reload…");
    await fixture.click("Reload from disk");
    await vi.waitFor(() => expect(fixture.editorText).toBe("base"));
    fixture.setWritable(true);
    await fixture.flush();
    await fixture.remount();
    await fixture.flush();
    expect(fixture.disk).toEqual(text("base"));
    expect(fixture.pending).toBe(false);
    expect(fixture.requests).toHaveLength(1);
  });
});

describe("Try again while a save that failed for a transient reason is out again", () => {
  /** Types; the save never reaches the file, and its notice shows. */
  async function failedUnreached() {
    const fixture = await setup();
    fixture.failNextUnreached();
    await fixture.type(" mine");
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
    expect(fixture.disk).toEqual(text("base"));
    return fixture;
  }

  /** A folder flush sends the retained request again, with its reply held. */
  async function resentByFlush(fixture: Fixture) {
    fixture.holdWrites();
    await fixture.startFlush();
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(2));
    // That request's notice is still on screen, with its Try again.
    expect(fixture.visible(failedSave)).toBe(true);
  }

  it("Try again while it is out joins it, and its success shows Saved", async () => {
    await using fixture = await failedUnreached();
    const failed = fixture.requests.at(-1);
    await resentByFlush(fixture);
    await fixture.click("Try again");
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine")));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(fixture.visible(failedSave)).toBe(false);
    expect(fixture.requests).toEqual([failed, failed]);
    // The session kept the revision it wrote, so the next edit saves without a conflict.
    await fixture.type(" more");
    await fixture.flush();
    expect(fixture.disk).toEqual(text("base mine more"));
    expect(fixture.visible(notice)).toBe(false);
  });

  it("Try again while it is out authorizes no overwrite: an outside change ends at the conflict", async () => {
    await using fixture = await failedUnreached();
    // Another editor's change, which a read shows, so Try again would carry its revision.
    await fixture.outside(text("outside"));
    await resentByFlush(fixture);
    await fixture.click("Try again");
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    await fixture.flush();
    expect(fixture.visible(notice)).toBe(true);
    expect(fixture.disk).toEqual(text("outside"));
    expect(fixture.pending).toBe(true);
    expect(fixture.requests).toHaveLength(2);
  });

  /**
   * Lets the request's reply go with the journal write that follows it held. In that moment the
   * request has settled but its notice is still on screen: clicks its Try again, then lets the
   * journal go.
   */
  async function tryAgainAsItSettles(fixture: Fixture) {
    await resentByFlush(fixture);
    fixture.holdJournal();
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.journalWritesWaiting).toBeGreaterThan(0));
    expect(fixture.visible(failedSave)).toBe(true);
    await fixture.click("Try again");
    await fixture.releaseJournal();
  }

  it("Try again as it succeeds sends nothing more and ends Saved at the new revision", async () => {
    await using fixture = await failedUnreached();
    const failed = fixture.requests.at(-1);
    await tryAgainAsItSettles(fixture);
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(fixture.disk).toEqual(text("base mine"));
    expect(fixture.visible(failedSave)).toBe(false);
    expect(fixture.requests).toEqual([failed, failed]);
    await fixture.type(" more");
    await fixture.flush();
    expect(fixture.disk).toEqual(text("base mine more"));
    expect(fixture.visible(notice)).toBe(false);
  });

  it("Try again as it meets an outside change writes nothing and ends at the conflict", async () => {
    await using fixture = await failedUnreached();
    await fixture.outside(text("outside"));
    await tryAgainAsItSettles(fixture);
    await fixture.flush();
    expect(fixture.disk).toEqual(text("outside"));
    expect(fixture.requests).toHaveLength(2);
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    expect(fixture.visible(notice)).toBe(true);
    expect(fixture.pending).toBe(true);
  });

  it("a conflict after Try again clears once a read shows the file matches the draft", async () => {
    await using fixture = await failedUnreached();
    await fixture.outside(text("outside"));
    await tryAgainAsItSettles(fixture);
    await vi.waitFor(() => expect(fixture.enabled("Review changes")).toBe(true));
    // Another editor makes the file the same as this draft.
    await fixture.outside(text("base mine"));
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    await vi.waitFor(() => expect(fixture.visible(notice)).toBe(false));
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.disk).toEqual(text("base mine"));
  });
});

// A choice made while a save is out is applied after its reply, and the file can be
// closed by then. The app's copy of the draft must go all the same, or it comes back as saved.
describe("Reload from disk, applied after the file was closed", () => {
  /** A save of "base mine" is out and " more" was typed after it. */
  async function savingWithNewerTyping(first: "ordinary" | "sent again after a failure") {
    const fixture = await setup();
    await fixture.type(" mine");
    if (first !== "ordinary") {
      fixture.failNextUnreached();
      await fixture.flush();
      await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
    }
    const sent = fixture.requests.length;
    fixture.holdWrites();
    await fixture.startFlush();
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(sent + 1));
    await fixture.type(" more");
    return fixture;
  }
  const chooseReload = async (fixture: Fixture) => {
    await fixture.click("Reload file");
    await fixture.click("Reload from disk");
  };
  /** The held save lands, and the closed file's session settles. */
  const landsWhileClosed = async (fixture: Fixture) => {
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine")));
    await fixture.flush();
  };

  it.each(["ordinary", "sent again after a failure"] as const)(
    "never brings the discarded text back over a later outside change (%s save)",
    async (first) => {
      await using fixture = await savingWithNewerTyping(first);
      await chooseReload(fixture);
      await fixture.close();
      await landsWhileClosed(fixture);
      await fixture.outside(text("outside"), false);

      await fixture.reopen();
      await vi.waitFor(() => expect(fixture.editorText).toBe("outside"));
      expect(fixture.pending).toBe(false);
      await fixture.type(" x");
      await fixture.flush();
      expect(fixture.disk).toEqual(text("outside x"));
      expect(fixture.requests.map((request) => request.contents)).not.toContain("base mine more");
    },
  );

  it("keeps and saves typing that nobody discarded when the file is closed", async () => {
    await using fixture = await savingWithNewerTyping("ordinary");
    await fixture.close();
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine more")));
    await fixture.reopen();
    expect(fixture.editorText).toBe("base mine more");
  });

  it("keeps text typed after the choice", async () => {
    await using fixture = await savingWithNewerTyping("ordinary");
    await chooseReload(fixture);
    await fixture.type(" again");
    await fixture.close();
    await fixture.releaseWrites();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine more again")));
    await fixture.reopen();
    expect(fixture.editorText).toBe("base mine more again");
  });

  it("keeps text typed in the reopened file before the reply", async () => {
    await using fixture = await savingWithNewerTyping("ordinary");
    await chooseReload(fixture);
    await fixture.close();
    await fixture.reopen();
    expect(fixture.editorText).toBe("base mine more");
    await fixture.type(" again");
    await fixture.releaseWrites();
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.disk).toEqual(text("base mine more again")));
    expect(fixture.editorText).toBe("base mine more again");
  });

  it.each([
    { typedAfter: false, shows: "outside" },
    { typedAfter: true, shows: "base mine more again" },
  ])(
    "a refused save drops only discarded text (typed after the choice: $typedAfter)",
    async ({ typedAfter, shows }) => {
      await using fixture = await savingWithNewerTyping("ordinary");
      await chooseReload(fixture);
      if (typedAfter) await fixture.type(" again");
      await fixture.close();
      await fixture.outside(text("outside"), false);
      await fixture.releaseWrites();
      await fixture.flush();
      await fixture.reopen();
      await vi.waitFor(() => expect(fixture.editorText).toBe(shows));
      expect(fixture.disk).toEqual(text("outside"));
    },
  );
});
