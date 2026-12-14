import { act, render } from "../../../test/render";
import "../../index.css";

import { EditStateManager, type Editor } from "@pierre/diffs/edit";
import {
  EnvironmentId,
  ProjectReadFileError,
  ProjectWriteFileError,
  ThreadId,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
} from "@t3tools/contracts";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const runtime = vi.hoisted(() => ({
  editor: null as Editor<"file", unknown, undefined> | null,
  project: null as null | ((contents: string) => void),
  confirm: null as null | ((file: ProjectReadFileResult) => void),
  write:
    vi.fn<
      (request: {
        input: ProjectWriteFileInput;
      }) => Promise<AsyncResult.AsyncResult<ProjectWriteFileResult, ProjectWriteFileError>>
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
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: (() => ({ ...useContext(QueryContext)!, refresh: () => {} })) as never,
  setProjectFileQueryData: ((_environment, _cwd, _path, contents) => {
    runtime.project!(contents);
  }) as typeof import("./projectFilesQueryState").setProjectFileQueryData,
  // A confirmed save becomes the cached read, as the query cache does.
  confirmProjectFileQueryData: ((_environment, _cwd, _path, contents, revision) => {
    runtime.confirm!(snapshot(contents, revision));
    return true;
  }) as typeof import("./projectFilesQueryState").confirmProjectFileQueryData,
}));

import { EditableFileSurface } from "./FilePreviewPanel";
import {
  clearWorkspaceFileSessionsForTests,
  useFileSaveCoordinator,
  workspaceFileSessionFlush,
} from "./useFileSaveCoordinator";
import { useWorkspaceFileRefresh } from "~/scient/fileSurfaces/useWorkspaceFileRefresh";
import { ScientFileFreshnessNotices } from "~/scient/fileSurfaces/ScientFileFreshnessControls";
import { projectEnvironment } from "~/state/projects";
import { indexedDbMarkdownDrafts } from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";

const target = {
  environmentId: EnvironmentId.make("overwrite-recovery-browser"),
  cwd: "/overwrite-recovery-browser",
  relativePath: "notes.txt",
};
const snapshot = (contents: string, revision: string): ProjectReadFileResult => ({
  contents,
  revision,
  relativePath: target.relativePath,
  byteLength: contents.length,
  truncated: false,
});
const surfaceProps = {
  ...target,
  composerDraftTarget: { environmentId: target.environmentId, threadId: ThreadId.make("o") },
  resolvedTheme: "light" as const,
  revealRequestId: 0,
  wordWrap: false,
  onPostRender: () => {},
};
interface Query {
  readonly data: ProjectReadFileResult | null;
  readonly authoritativeData: ProjectReadFileResult | null;
  readonly readError: ProjectReadFileError | null;
  readonly failure: string | null;
  readonly failureReason: null;
}
const QueryContext = createContext<Query | null>(null);

/** What is on disk: readable text, or bytes that are not UTF-8 at `revision`. */
type Disk =
  | { readonly text: true; readonly file: ProjectReadFileResult }
  | { readonly text: false; readonly revision: string };

/**
 * The panel's composition: the refresh hook, the panel's own save coordinator, its notice, and
 * the editor, which a file read as not UTF-8 replaces with the attachment preview.
 */
async function setup() {
  EditStateManager.clearAll();
  runtime.editor = null;
  runtime.write.mockReset();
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
  let disk: Disk = { text: true, file: snapshot("base", "r0") };
  let writable = true;
  let setDisk!: (next: Disk) => void;
  function Host() {
    // The last good read stays as the authoritative copy while a later read fails.
    const [lastRead, setLastRead] = useState(snapshot("base", "r0"));
    const [unreadable, setUnreadable] = useState(false);
    const [optimistic, setOptimistic] = useState<ProjectReadFileResult | null>(null);
    useLayoutEffect(() => {
      setDisk = (next) => {
        disk = next;
        setUnreadable(!next.text);
        if (next.text) setLastRead(next.file);
      };
      runtime.project = (contents) => setOptimistic({ ...lastRead, contents });
      runtime.confirm = (file) => {
        setOptimistic(null);
        setLastRead(file);
      };
    }, [lastRead]);
    const readError = unreadable
      ? new ProjectReadFileError({
          cwd: target.cwd,
          relativePath: target.relativePath,
          failure: "binary_file",
        })
      : null;
    return (
      <QueryContext
        value={{
          data: optimistic ?? lastRead,
          authoritativeData: lastRead,
          readError,
          failure: readError?.failure ?? null,
          failureReason: null,
        }}
      >
        <Panel />
      </QueryContext>
    );
  }
  function Panel() {
    const [dirty, setDirty] = useState(false);
    const refresh = useWorkspaceFileRefresh({
      ...target,
      loadAsText: true,
      sourcePending: dirty,
      workspaceMutationId: null,
    });
    const query = refresh.file as unknown as Query;
    const handlers = {
      onPendingChange: (_path: string, value: boolean) => setDirty(value),
      onSaveFailure: refresh.handleSaveFailure,
      onSaveConfirmed: refresh.handleSaveConfirmed,
      onSaveResolutionApplied: refresh.handleSaveResolutionApplied,
      saveResolution: refresh.saveResolution,
    };
    useFileSaveCoordinator({
      ...target,
      enabled: query.authoritativeData !== null,
      revision: query.authoritativeData?.revision ?? "",
      initialSource: query.authoritativeData?.contents ?? "",
      ...handlers,
    });
    return (
      <>
        <output>{dirty ? "Unsaved" : "Saved"}</output>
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
        {query.readError?.failure === "binary_file" ? (
          <p>Couldn't open this file</p>
        ) : (
          <EditableFileSurface
            {...surfaceProps}
            {...handlers}
            contents={query.data!.contents}
            initialSource={query.authoritativeData!.contents}
            revision={query.authoritativeData!.revision}
          />
        )}
      </>
    );
  }
  let saves = 0;
  runtime.write.mockImplementation(async ({ input }) => {
    const current = disk.text ? disk.file.revision : disk.revision;
    if (input.expectedRevision !== current)
      return AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({
            ...target,
            failure: "revision_conflict",
            currentRevision: current,
          }),
        ),
      );
    if (!disk.text)
      return AsyncResult.failure(
        Cause.fail(new ProjectWriteFileError({ ...target, failure: "binary_file" })),
      );
    // A denied or full disk: the save failed before anything was written.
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
    saves += 1;
    disk = { text: true, file: snapshot(input.contents, `saved-${saves}`) };
    return AsyncResult.success({ relativePath: target.relativePath, revision: `saved-${saves}` });
  });
  const screen = stack.use(await render(<Host />, { router: false }));
  screen.container.style.cssText = "display:flex;flex-direction:column;width:800px;height:500px";
  await vi.waitFor(() => expect(runtime.editor?.getText()).toBe("base"));
  const button = (name: string) =>
    [...screen.container.querySelectorAll("button")].find(
      (entry) => entry.textContent?.trim() === name,
    ) ?? null;
  return {
    screen,
    button,
    click: async (name: string) => {
      const found = button(name);
      expect(found?.disabled).toBe(false);
      await act(async () => found!.click());
    },
    type: (text: string) =>
      act(() =>
        runtime.editor!.applyEdits([
          {
            range: {
              start: { line: 0, character: runtime.editor!.getText().length },
              end: { line: 0, character: runtime.editor!.getText().length },
            },
            newText: text,
          },
        ]),
      ),
    replace: (next: Disk) => act(() => setDisk(next)),
    flush: () => act(() => workspaceFileSessionFlush.flushWhere(() => true)),
    setWritable: (value: boolean) => (writable = value),
    get disk() {
      return disk;
    },
    get pending() {
      return screen.container.querySelector("output")?.textContent === "Unsaved";
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("an overwrite that fails", () => {
  /** Types, then a change on disk brings up the notice with both choices. */
  async function conflicted() {
    const fixture = await setup();
    await fixture.type(" mine");
    await fixture.replace({ text: true, file: snapshot("outside", "r1") });
    await fixture.flush();
    await vi.waitFor(() => expect(fixture.button("Use my edits")?.disabled).toBe(false));
    return fixture;
  }
  const failedSave = (fixture: Awaited<ReturnType<typeof setup>>) =>
    fixture.screen.container.querySelector('[role="alert"]')?.textContent ?? "";

  // regression: after a refused overwrite both choices stayed disabled and nothing saved again.
  it("offers both choices again over a file that is not UTF-8, then saves once it is text", async () => {
    await using fixture = await conflicted();
    await fixture.replace({ text: false, revision: "latin1" });
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() => expect(failedSave(fixture)).toContain("Couldn’t save"));
    expect(fixture.button("Use my edits")?.disabled).toBe(false);
    expect(fixture.button("Reload from disk")?.disabled).toBe(false);
    expect(fixture.disk).toEqual({ text: false, revision: "latin1" });
    expect(fixture.pending).toBe(true);

    await fixture.replace({ text: true, file: snapshot("outside again", "r3") });
    await vi.waitFor(() => expect(fixture.button("Use my edits")?.disabled).toBe(false));
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() =>
      expect(fixture.disk).toMatchObject({ text: true, file: { contents: "base mine" } }),
    );
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(failedSave(fixture)).toBe("");
    expect(fixture.button("Use my edits")).toBeNull();
  });

  it("offers both choices again after a write that failed, then saves once writing works", async () => {
    await using fixture = await conflicted();
    fixture.setWritable(false);
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() => expect(failedSave(fixture)).toContain("Couldn’t save"));
    expect(fixture.button("Use my edits")?.disabled).toBe(false);
    expect(fixture.button("Reload from disk")?.disabled).toBe(false);
    expect(fixture.disk).toMatchObject({ text: true, file: { contents: "outside" } });
    expect(fixture.pending).toBe(true);

    fixture.setWritable(true);
    await fixture.click("Use my edits");
    await fixture.click("Overwrite disk");
    await vi.waitFor(() =>
      expect(fixture.disk).toMatchObject({ text: true, file: { contents: "base mine" } }),
    );
    await vi.waitFor(() => expect(fixture.pending).toBe(false));
    expect(failedSave(fixture)).toBe("");
  });
});
