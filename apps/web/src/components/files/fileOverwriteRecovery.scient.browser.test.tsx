import { act, render } from "../../../test/render";
import "../../index.css";

import { RegistryContext } from "@effect/atom-react";
import { EditStateManager, type Editor } from "@pierre/diffs/edit";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import {
  EnvironmentId,
  ProjectReadFileError,
  ProjectWriteFileError,
  ThreadId,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const runtime = vi.hoisted(() => ({
  editor: null as Editor<"file", unknown, undefined> | null,
  read: null as unknown,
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
// The real query cache, over a read that answers from the fake disk below.
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      readFile: (() => runtime.read) as never,
    },
  };
});

import { EditableFileSurface } from "./FilePreviewPanel";
import {
  clearWorkspaceFileSessionsForTests,
  useFileSaveCoordinator,
  workspaceFileSessionFlush,
} from "./useFileSaveCoordinator";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useWorkspaceFileRefresh } from "~/scient/fileSurfaces/useWorkspaceFileRefresh";
import { ScientFileFreshnessNotices } from "~/scient/fileSurfaces/ScientFileFreshnessControls";
import { projectEnvironment } from "~/state/projects";
import { indexedDbMarkdownDrafts } from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";

/** What is on disk: readable text, or bytes that are not UTF-8 at `revision`. */
type Disk =
  | { readonly text: true; readonly contents: string; readonly revision: string }
  | { readonly text: false; readonly revision: string };
const text = (contents: string, revision: string): Disk => ({ text: true, contents, revision });

let files = 0;

/**
 * The panel's composition over the real query cache: the refresh hook, the panel's own save
 * coordinator, its notice, a header reload, and the editor, which a file read as not UTF-8
 * replaces with the attachment preview. Reads go to the fake disk and can be held back.
 */
async function setup() {
  files += 1;
  const target = {
    environmentId: EnvironmentId.make("overwrite-recovery-browser"),
    cwd: "/overwrite-recovery-browser",
    relativePath: `notes-${files}.txt`,
  };
  EditStateManager.clearAll();
  runtime.editor = null;
  runtime.write.mockReset();
  let disk: Disk = text("base", "r0");
  let readsFail = false;
  let writable = true;
  let dropReply = false;
  let held: Array<() => void> | null = null;
  const writes: string[] = [];
  const delivered = new Map<string, string>();
  const readError = (failure: "binary_file" | "operation_failed") =>
    new ProjectReadFileError({ ...target, failure });
  // A read sees the disk when it starts, and answers when it is let go.
  runtime.read = Atom.make(
    Effect.suspend(() => {
      const seen = disk;
      const failing = readsFail;
      return Effect.promise(() =>
        held === null ? Promise.resolve() : new Promise<void>((go) => held!.push(go)),
      ).pipe(
        Effect.flatMap(() =>
          failing
            ? Effect.fail(readError("operation_failed"))
            : seen.text
              ? Effect.succeed<ProjectReadFileResult>({
                  relativePath: target.relativePath,
                  contents: seen.contents,
                  revision: seen.revision,
                  byteLength: seen.contents.length,
                  truncated: false,
                })
              : Effect.fail(readError("binary_file")),
        ),
      );
    }),
  ).pipe(Atom.keepAlive);
  const stack = new AsyncDisposableStack();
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
  runtime.write.mockImplementation(async ({ input }) => {
    // A request already carried out answers as it did, as the server's mutation receipts do.
    const receipt = input.mutationId === undefined ? undefined : delivered.get(input.mutationId);
    if (receipt !== undefined)
      return AsyncResult.success({ relativePath: target.relativePath, revision: receipt });
    if (input.expectedRevision !== disk.revision)
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "revision_conflict",
            currentRevision: disk.revision,
          }),
        ),
      );
    if (!disk.text)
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
    writes.push(input.contents);
    disk = text(input.contents, `saved-${writes.length}`);
    if (input.mutationId !== undefined) delivered.set(input.mutationId, disk.revision);
    if (dropReply) {
      dropReply = false;
      return AsyncResult.failure(
        Cause.fail(new ConnectionTransientError({ reason: "transport", detail: "closed 1006" })),
      );
    }
    return AsyncResult.success({ relativePath: target.relativePath, revision: disk.revision });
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
    const file = refresh.file;
    const handlers = {
      onPendingChange: (_path: string, value: boolean) => setDirty(value),
      onSaveFailure: refresh.handleSaveFailure,
      onSaveConfirmed: refresh.handleSaveConfirmed,
      onSaveResolutionApplied: refresh.handleSaveResolutionApplied,
      saveResolution: refresh.saveResolution,
    };
    useFileSaveCoordinator({
      ...target,
      enabled: file.authoritativeData !== null,
      revision: file.authoritativeData?.revision ?? "",
      initialSource: file.authoritativeData?.contents ?? "",
      ...handlers,
    });
    return (
      <>
        <output>{dirty ? "Unsaved" : "Saved"}</output>
        <button type="button" onClick={refresh.requestManualReload}>
          Reload file
        </button>
        <ScientFileFreshnessNotices
          relativePath={target.relativePath}
          notice={refresh.reloadNotice}
          readError={null}
          saveError={refresh.saveError}
          saveRetryReady={refresh.saveRetryReady}
          hasFallbackData
          onCancel={refresh.cancelReloadNotice}
          onReload={refresh.requestManualReload}
          onRequestOverwrite={refresh.requestOverwrite}
          onRetrySave={refresh.requestRetrySave}
          onResolve={refresh.resolveReloadNotice}
        />
        {file.readError?.failure === "binary_file" ? (
          <p>Couldn't open this file</p>
        ) : file.data !== null && file.authoritativeData !== null ? (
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
            initialSource={file.authoritativeData.contents}
            revision={file.authoritativeData.revision}
          />
        ) : null}
      </>
    );
  }
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Panel />
      </RegistryContext.Provider>,
      { router: false },
    ),
  );
  screen.container.style.cssText = "display:flex;flex-direction:column;width:800px;height:500px";
  await vi.waitFor(() => expect(runtime.editor?.getText()).toBe("base"));
  const button = (name: string) =>
    [...screen.container.querySelectorAll("button")].find(
      (entry) => entry.textContent?.trim() === name,
    ) ?? null;
  const visible = (phrase: string) => screen.container.textContent?.includes(phrase) ?? false;
  const fixture = {
    screen,
    button,
    visible,
    enabled: (name: string) => button(name) !== null && !button(name)!.disabled,
    click: async (name: string) => {
      const found = button(name);
      expect(found?.disabled, name).toBe(false);
      await act(async () => found!.click());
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
    /** Changes the file from outside; the watcher's read follows unless `read` is false. */
    outside: async (next: Disk, read = true) => {
      disk = next;
      if (read) await act(() => appAtomRegistry.refresh(runtime.read as never));
    },
    flush: () => act(() => workspaceFileSessionFlush.flushWhere(() => true)),
    remount: () => act(() => remount()),
    holdReads: () => (held = []),
    releaseReads: async () => {
      const waiting = held ?? [];
      held = null;
      await act(async () => {
        for (const go of waiting) go();
      });
    },
    setReadsFail: (value: boolean) => (readsFail = value),
    setWritable: (value: boolean) => (writable = value),
    dropNextReply: () => (dropReply = true),
    get disk() {
      return disk;
    },
    writes,
    get editorText() {
      return runtime.editor?.getText() ?? null;
    },
    get pending() {
      return screen.container.querySelector("output")?.textContent === "Unsaved";
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
  return fixture;
}
type Fixture = Awaited<ReturnType<typeof setup>>;

const notice = "This file changed on disk while you were editing. Nothing was overwritten.";
const failedSave = "Couldn’t save";

/** Types, and a save meets an outside change that a read already showed. */
async function conflicted() {
  const fixture = await setup();
  await fixture.type(" mine");
  await fixture.outside(text("outside", "r1"));
  await fixture.flush();
  await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
  return fixture;
}

/**
 * The reviewer's first step: an edit on r0, a read of r1 while the draft shows, then r2 on disk
 * and a save that conflicts before the read of r2 comes back.
 */
async function conflictedAheadOfRead() {
  const fixture = await setup();
  await fixture.type(" mine");
  await fixture.outside(text("r1 text", "r1"));
  fixture.holdReads();
  await fixture.outside(text("r2 text", "r2"));
  await fixture.flush();
  await vi.waitFor(() => expect(fixture.visible(notice)).toBe(true));
  return fixture;
}

async function savesWithTwoClicks(fixture: Fixture, contents: string) {
  await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
  await fixture.click("Use my edits");
  await fixture.click("Overwrite disk");
  await vi.waitFor(() => expect(fixture.disk).toMatchObject({ text: true, contents }));
  await vi.waitFor(() => expect(fixture.pending).toBe(false));
  expect(fixture.visible(notice)).toBe(false);
}

describe("a conflict whose newer read is still on its way", () => {
  it("H2: waits for that read, then the two clicks save over it", async () => {
    await using fixture = await conflictedAheadOfRead();
    expect(fixture.enabled("Use my edits")).toBe(false);
    await fixture.releaseReads();
    await savesWithTwoClicks(fixture, "base mine");
    expect(fixture.writes).toEqual(["base mine"]);
  });

  it("M1: offers Reload only once the newer read can replace the draft", async () => {
    await using fixture = await conflictedAheadOfRead();
    expect(fixture.enabled("Reload from disk")).toBe(false);
    expect(fixture.pending).toBe(true);
    await fixture.releaseReads();
    await vi.waitFor(() => expect(fixture.enabled("Reload from disk")).toBe(true));
    await fixture.click("Reload from disk");
    await vi.waitFor(() => expect(fixture.editorText).toBe("r2 text"));
    expect(fixture.pending).toBe(false);
    expect(fixture.writes).toEqual([]);
  });

  it("H1: a reload after a cancelled overwrite never discards later typing unasked", async () => {
    await using fixture = await conflictedAheadOfRead();
    await fixture.releaseReads();
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
    await fixture.click("Use my edits");
    await fixture.click("Cancel");
    await fixture.click("Reload from disk");
    await vi.waitFor(() => expect(fixture.editorText).toBe("r2 text"));
    await fixture.type(" NEW");
    await fixture.outside(text("r1 text", "r1b"));
    await fixture.remount();
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.editorText).toBe("r2 text NEW"));
    expect(fixture.pending).toBe(true);
    expect(fixture.disk).toMatchObject({ contents: "r1 text" });
    await fixture.click("Reload file");
    expect(fixture.editorText).toBe("r2 text NEW");
    expect(fixture.writes).toEqual([]);
  });

  it("H1: a cancelled overwrite is not carried out later over a file the editor never showed", async () => {
    await using fixture = await conflictedAheadOfRead();
    await fixture.releaseReads();
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
    await fixture.click("Use my edits");
    await fixture.click("Cancel");
    await fixture.type(" NEW");
    await fixture.outside(text("r1 text", "r1b"));
    await fixture.remount();
    await fixture.flush();
    expect(fixture.disk).toMatchObject({ contents: "r1 text" });
    expect(fixture.writes).toEqual([]);
    expect(fixture.pending).toBe(true);
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
  });
});

describe("an overwrite whose reply is lost", () => {
  it("M2: does not say nothing was overwritten, and Try again sends the same request", async () => {
    await using fixture = await conflicted();
    fixture.dropNextReply();
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() => expect(fixture.visible(failedSave)).toBe(true));
    expect(fixture.visible(notice)).toBe(false);
    expect(fixture.disk).toMatchObject({ contents: "base mine" });
    await fixture.click("Try again");
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(fixture.writes).toEqual(["base mine"]);
  });
});

describe("an awaited read that cannot show the file", () => {
  // regression: the wait for a non-UTF-8 revision had no end, and both choices stayed disabled.
  it("gives both choices back after a refused overwrite, then saves once the file is text", async () => {
    await using fixture = await conflicted();
    await fixture.outside({ text: false, revision: "latin1" });
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
    expect(fixture.enabled("Reload from disk")).toBe(true);
    expect(fixture.visible(notice)).toBe(true);
    expect(fixture.visible(failedSave)).toBe(true);
    expect(fixture.disk).toEqual({ text: false, revision: "latin1" });
    expect(fixture.pending).toBe(true);
    // A reload that cannot read the file changes nothing.
    await fixture.click("Reload from disk");
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
    expect(fixture.pending).toBe(true);

    await fixture.outside(text("outside again", "r3"));
    await vi.waitFor(() => expect(fixture.editorText).toBe("base mine"));
    await savesWithTwoClicks(fixture, "base mine");
    expect(fixture.visible(failedSave)).toBe(false);
  });

  it("gives both choices back when the read fails, keeps them through a remount, then saves", async () => {
    await using fixture = await conflicted();
    fixture.setReadsFail(true);
    await fixture.outside(text("unseen", "r2"));
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() => expect(fixture.enabled("Use my edits")).toBe(true));
    expect(fixture.visible(failedSave)).toBe(true);
    expect(fixture.editorText).toBe("base mine");
    expect(fixture.pending).toBe(true);

    await fixture.remount();
    await vi.waitFor(() => expect(fixture.editorText).toBe("base mine"));
    expect(fixture.enabled("Use my edits")).toBe(true);
    expect(fixture.enabled("Reload from disk")).toBe(true);

    fixture.setReadsFail(false);
    await fixture.outside(text("readable", "r3"));
    await savesWithTwoClicks(fixture, "base mine");
    expect(fixture.disk).toMatchObject({ contents: "base mine" });
  });
});
