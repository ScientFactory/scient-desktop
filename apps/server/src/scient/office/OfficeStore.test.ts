// oxlint-disable effecttsgo/node-builtin-import -- the fixture writes Word files and journals directly.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as McpSchema from "effect/ai/McpSchema";
import { liftScientToolImages } from "../../mcp/scientToolImages.ts";
import { ScientOfficeToolkit } from "../../mcp/toolkits/office/tools.ts";
import { ScientOfficeToolkitHandlersLive } from "../../mcp/toolkits/office/handlers.ts";
import { WorkspaceBindingResolver } from "../projectScope/WorkspaceBindingResolver.ts";
import {
  workspaceResolverForTest,
  workspaceScopeForTest,
} from "../projectScope/WorkspaceBindingTestUtils.ts";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { ServerSettingsService } from "../../serverSettings.ts";
import { inspectionHint, viewWord } from "../../mcp/toolkits/office/view.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import * as DocumentBroker from "../documents/DocumentHostBroker.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { OfficeDocument, readWord } from "@scientfactory/scient-office";
import type {
  OfficeEvent,
  OfficeSendInput,
  OfficeStatus,
  WordPanel,
} from "@t3tools/contracts/scientOffice";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { textOf } from "../../../../../packages/scient-office/src/testDocument.ts";
import { smallFile, wordFile } from "../../../../../packages/scient-office/src/testPeers.ts";
import * as ServerConfig from "../../config.ts";
import { wordContext, WordContextResult } from "../../mcp/toolkits/office/context.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { layerKnownWorkspacesAllowAll } from "../workspace/knownWorkspaces.testkit.ts";
import {
  hashOf,
  journalEntries,
  journalSaved,
  journalSaving,
  readJournal,
  startJournal,
} from "./officeJournal.ts";
import * as OfficeStore from "./OfficeStore.ts";
import {
  noteToolFailure,
  type ToolFailureFacts,
  ToolFailureNote,
} from "../../telemetry/ScientMcpAnalytics.ts";

/** The editor that Scient's page uses, without a page. The server has no types for the rest of it. */
interface Editor {
  readonly client: {
    readonly had: { readonly documentId?: string; readonly have?: number };
    hear(event: OfficeEvent): void;
    lost(): void;
    save(): void;
    setPanel(panel: WordPanel | null): void;
    subscribe(listener: () => void): () => void;
    view(): {
      readonly version: string | null;
      readonly isWaiting: boolean;
      readonly isKept: boolean;
      readonly refused: "stale" | "other" | null;
      readonly status: OfficeStatus | null;
      readonly opened: {
        readonly session: {
          readonly turn: { readonly number: number | null; readonly isMine: boolean };
        };
      } | null;
    };
  };
  readonly texts: ReadonlyArray<string>;
  readonly drafts: ReadonlyArray<string>;
  readonly late: ReadonlyArray<string>;
  type(paragraph: number, text: string, offset?: number): void;
  erase(paragraph: number, start: number, end: number): void;
  close(): void;
}
interface Shelf {
  readonly kept: ReadonlyMap<string, unknown>;
  /** Windows that are open. */
  readonly open: Set<string>;
  isFull: boolean;
}
const EDITOR: string = NodePath.join(
  import.meta.dirname,
  "../../../../../packages/scient-office/src/testClient.ts",
);
const { TestClient, TestShelf } = (await import(EDITOR)) as {
  readonly TestClient: new (
    options: {
      send(sending: Omit<OfficeSendInput, "clientId">): Promise<boolean>;
      again(): void;
    },
    shelf: Shelf,
  ) => Editor;
  readonly TestShelf: new () => Shelf;
};

/** The module itself, whose functions a test can replace. */
const realFS = NodeModule.createRequire(import.meta.url)("node:fs") as {
  writeSync: typeof NodeFS.writeSync;
};
const temporary = (name: string) =>
  NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), name)));
const fixture = Effect.acquireRelease(
  Effect.sync(() => {
    const base = temporary("scient-office-");
    const [cwd, state] = [NodePath.join(base, "project"), NodePath.join(base, "state")];
    for (const folder of [cwd, state]) NodeFS.mkdirSync(folder);
    return { base, cwd, state, file: NodePath.join(cwd, "paper.docx") };
  }),
  ({ base }) => Effect.promise(() => NodeFSP.rm(base, { recursive: true, force: true })),
);
type Fixture = Effect.Success<typeof fixture>;
type Before = Effect.Effect<void, WorkspaceFileSystem.WorkspaceFileSystemOperationError>;
/** The files, each write of which first waits for `before`, and has `written` right after it. */
const slowFiles = (before: Before, written: Effect.Effect<void>) =>
  Layer.effect(
    WorkspaceFileSystem.WorkspaceFileSystem,
    Effect.map(WorkspaceFileSystem.WorkspaceFileSystem, (files) => ({
      ...files,
      writeBinaryFile: (...args: Parameters<typeof files.writeBinaryFile>) =>
        Effect.tap(Effect.andThen(before, files.writeBinaryFile(...args)), () => written),
    })),
  ).pipe(Layer.provide(WorkspaceFileSystem.layer));
const layerFor = (
  { cwd, state }: Fixture,
  before: Before = Effect.void,
  written: Effect.Effect<void> = Effect.void,
) =>
  OfficeStore.layer.pipe(
    Layer.provide(slowFiles(before, written)),
    Layer.provide(layerKnownWorkspacesAllowAll),
    Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(ServerConfig.layerTest(cwd, state)),
    Layer.provide(NodeServices.layer),
  );
/** One run of the server, and what is in the file after it. */
const serve = <A, E>(
  on: Fixture,
  work: (store: Store) => Effect.Effect<A, E>,
  before?: Before,
  written?: Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    return yield* work(yield* OfficeStore.OfficeStore);
  }).pipe(Effect.provide(layerFor(on, before, written)));
const textIn = (file: string) => textOf(readWord(new Uint8Array(NodeFS.readFileSync(file))));
const at = (on: Fixture) => ({ cwd: on.cwd, path: "paper.docx" });
type Store = OfficeStore.OfficeStore["Service"];
const AGENT = "agent:1";
const read =
  (on: Fixture, actor = AGENT) =>
  (store: Store) =>
    Effect.map(
      store.read(at(on), actor, (all) => all),
      ({ paragraphs, ...rest }) => ({ ...rest, paragraphs, text: textOf(paragraphs) }),
    );
const journalOf = (on: Fixture, path?: string) => {
  // Different documents can have identical event sequences in the same project.
  const key =
    path === undefined
      ? undefined
      : hashOf(Buffer.from(NodeFS.realpathSync(NodePath.join(on.cwd, path)))).slice(0, 32);
  const found = NodeFS.readdirSync(on.base, { recursive: true, encoding: "utf8" }).find(
    (name) =>
      name.includes("scient-word") &&
      name.endsWith("log.ndjson") &&
      !name.includes(".damaged-") &&
      (key === undefined || NodePath.basename(NodePath.dirname(name)) === key),
  );
  return NodePath.dirname(NodePath.join(on.base, found!));
};
const until = (done: () => boolean, tries = 400): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (done()) return Effect.void;
    if (tries === 0) return Effect.die(new Error(`Never came true: ${done}`));
    return Effect.andThen(Effect.sleep(25), until(done, tries - 1));
  });

const whenVisible = (editor: Editor, ready: () => boolean) =>
  Effect.callback<void>((resume) => {
    if (ready()) return resume(Effect.void);
    const off = editor.client.subscribe(() => {
      if (ready()) {
        off();
        resume(Effect.void);
      }
    });
    return Effect.sync(off);
  });

/** A window on the store, with a line that can break. */
const windowOn = Effect.fn("windowOn")(function* (
  on: Fixture,
  store: Store,
  clientId: string,
  shelf: Shelf = new TestShelf(),
  path = "paper.docx",
) {
  const scope = yield* Effect.scope;
  const authors: string[] = [];
  /** What the server says does not arrive. */
  const hears = { nothing: false };
  const events: OfficeEvent[] = [];
  let line: Fiber.Fiber<void, unknown> | null = null;
  const work = yield* Queue.unbounded<Effect.Effect<void>>();
  const connect: Effect.Effect<void> = Stream.suspend(() =>
    store.connect({ cwd: on.cwd, path, clientId, ...editor.client.had }),
  ).pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => {
        events.push(event);
        if (event._tag === "opened") authors.push(event.author);
        // Nobody hears an answer that the disk does not have.
        if ("seq" in event)
          expect(readJournal(journalOf(on, path))!.record.log.length).toBeGreaterThanOrEqual(
            event.seq,
          );
        if (!hears.nothing) editor.client.hear(event);
      }),
    ),
    Effect.forkIn(scope),
    Effect.map((fiber) => void (line = fiber)),
  );
  const cut = Effect.suspend(() => {
    editor.client.lost();
    const old = line;
    line = null;
    return old === null ? Effect.void : Effect.asVoid(Fiber.interrupt(old));
  });
  const editor = new TestClient(
    {
      send: (sending) =>
        new Promise((resolve) => {
          if (line === null) return resolve(false);
          Queue.offerUnsafe(
            work,
            Effect.map(Effect.isSuccess(store.send({ clientId, ...sending })), resolve),
          );
        }),
      again: () => {
        if (line !== null) Queue.offerUnsafe(work, Effect.andThen(cut, connect));
      },
    },
    shelf,
  );
  yield* Queue.take(work).pipe(Effect.flatten, Effect.forever, Effect.forkScoped);
  yield* connect;
  yield* Effect.addFinalizer(() =>
    Effect.andThen(
      Effect.sync(() => editor.close()),
      cut,
    ),
  );
  yield* whenVisible(editor, () => editor.client.view().version !== null);
  return { editor, authors, shelf, connect, cut, hears, events };
});
// The browser's turn uses Date for typing activity. Simulate a pause after
// acknowledgement without replacing the server's timers or its filesystem.
const typingClock = Effect.acquireRelease(
  Effect.sync(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    return () => {
      vi.advanceTimersByTime(2_000);
    };
  }),
  () => Effect.sync(() => vi.useRealTimers()),
);

/** Its letters are in, and the server has them. */
const settled = (editor: Editor) =>
  whenVisible(editor, () => {
    const { isWaiting, opened } = editor.client.view();
    return !isWaiting && opened!.session.turn.isMine;
  });

/** What answered edits leave in the log. Each text goes before the paragraph with its number. */
const edits = async (file: Uint8Array, ...texts: ReadonlyArray<readonly [number, string]>) => {
  const document = new OfficeDocument(file);
  for (const each of texts) await insert(document, ...each);
  return { log: [...document.record.log], bytes: document.save().bytes };
};
const insert = (document: OfficeDocument, paragraph: number, text: string, start = 0) =>
  document.command(AGENT, (editor) =>
    editor.edit(
      [{ op: "replace", paragraph: editor.read()[paragraph]!.id, start, end: start, text }],
      { author: "A" },
    ),
  );

describe("officeJournal", () => {
  it.effect("adds what comes after a torn last line on a line of its own", () =>
    Effect.gen(function* () {
      const { base } = yield* fixture;
      const directory = NodePath.join(base, "journal");
      const file = smallFile(["abc"]);
      const { log } = yield* Effect.promise(() => edits(file, [0, "X"], [0, "Y"]));
      startJournal(directory, "d", { opening: file, log: [] }, file);
      journalEntries(directory, log.slice(0, 2));
      NodeFS.appendFileSync(NodePath.join(directory, "log.ndjson"), '{"all":[{"a":"person:1","e":');
      expect(readJournal(directory)!.record.log).toEqual(log.slice(0, 2));
      journalEntries(directory, log.slice(2));
      const { record, damaged } = readJournal(directory)!;
      expect([record.log, damaged]).toEqual([log, 0]);
      const again = new OfficeDocument(record.opening, record.log);
      expect(textOf(again.read())).toBe("YXabc");
      again.destroy();
    }),
  );
});

describe("OfficeStore", () => {
  it.live(
    "only reports visible, verified selections in the requested conversation and workspace",
    () =>
      Effect.gen(function* () {
        const on = yield* fixture;
        NodeFS.writeFileSync(on.file, smallFile(["Plain text", "שלום 60 mg"]));
        yield* serve(on, (store) =>
          Effect.gen(function* () {
            const { editor, cut, connect } = yield* windowOn(on, store, "ada");
            const context = (actor = AGENT, cwd = on.cwd, path?: string) =>
              wordContext({ cwd, actor, ...workspaceScopeForTest("test", cwd) }, path).pipe(
                Effect.provideService(OfficeStore.OfficeStore, store),
                Effect.map(Schema.decodeUnknownSync(WordContextResult)),
                Effect.map((result) => result.documents),
              );
            expect(yield* context()).toEqual([]);
            const { version, paragraphs } = yield* read(on)(store);
            const { documentId } = editor.client.had;
            expect(version).toBe(editor.client.view().version);
            expect((yield* store.snapshot(at(on))).version).toBe(version);
            const selection = {
              version,
              from: { paragraph: paragraphs[0]!.id, offset: 6 },
              to: { paragraph: paragraphs[1]!.id, offset: 7 },
              text: "text\nשלום 60",
            };
            const panel = {
              threadId: "1",
              visible: true,
              waitingDrafts: 0,
              pending: false,
              selection,
            };
            const show = (update: Partial<typeof panel>) =>
              store.send({
                clientId: "ada",
                documentId: documentId!,
                panel: { ...panel, ...update },
              });
            const reported = context().pipe(
              Effect.repeat({ while: (documents) => documents.length === 0 }),
              Effect.timeout("3 seconds"),
            );
            editor.client.setPanel(panel);
            expect((yield* reported)[0]!.editors[0]!.selection?.text).toBe(selection.text);
            yield* cut;
            expect(yield* context()).toEqual([]);
            yield* connect;
            expect((yield* reported)[0]!.editors[0]!.selection?.text).toBe(selection.text);
            expect(yield* context("agent:2")).toEqual([]);
            expect(yield* context(AGENT, on.base)).toEqual([]);
            expect(yield* context(AGENT, on.cwd, "other.docx")).toEqual([]);
            const { version: _version, ...span } = selection;
            expect(yield* context()).toEqual([
              {
                path: "paper.docx",
                version,
                saved: true,
                editors: [{ visible: true, waitingDrafts: 0, pending: false, selection: span }],
              },
            ]);
            // Joining and refusing an unread edit affect journal position only.
            const had = editor.client.had.have!;
            const second = yield* windowOn(on, store, "ben");
            yield* until(() => editor.client.had.have! > had);
            expect(second.editor.client.view().version).toBe(version);
            expect((yield* context())[0]!.editors[0]!.selection).toEqual(span);
            yield* Effect.flip(
              store.edit(
                at(on),
                "agent:unread",
                [{ op: "replace", paragraph: paragraphs[0]!.id, old: "Plain", new: "Changed" }],
                { author: "Agent" },
              ),
            );
            expect((yield* store.snapshot(at(on))).version).toBe(version);
            expect((yield* context())[0]!.editors[0]!.selection).toEqual(span);
            expect(editor.client.view().version).toBe(version);
            yield* show({ visible: false });
            expect((yield* context())[0]!.editors[0]!.selection).toBeUndefined();
            for (const update of [
              { pending: true, waitingDrafts: 2 },
              { selection: { ...selection, text: "new value" } },
              { selection: { ...selection, from: { paragraph: "missing", offset: 0 } } },
              { selection: { ...selection, to: { ...selection.to, offset: 9999 } } },
            ]) {
              yield* show(update);
              const [reported] = (yield* context())[0]!.editors;
              expect(reported!.selection).toBeUndefined();
              expect(reported!.selectionStale).toBe(true);
            }
            yield* show({});
            editor.type(0, "added ");
            yield* settled(editor);
            const [changed] = yield* context();
            expect(changed!.version).not.toBe(version);
            expect(editor.client.view().version).toBe(changed!.version);
            yield* until(() => second.editor.client.view().version === changed!.version);
            expect(changed!.editors[0]!.selection).toBeUndefined();
            expect(changed!.editors[0]!.selectionStale).toBe(true);
            yield* cut;
            expect(yield* context()).toEqual([]);
          }).pipe(Effect.scoped),
        );
      }),
  );

  it.live(
    "replays the same content version after a restart and a window joining after an edit",
    () =>
      Effect.gen(function* () {
        const on = yield* fixture;
        NodeFS.writeFileSync(on.file, smallFile(["Text"]));
        const version = yield* serve(on, (store) =>
          Effect.gen(function* () {
            const { editor } = yield* windowOn(on, store, "before");
            editor.type(0, "New ");
            yield* settled(editor);
            yield* windowOn(on, store, "other");
            return (yield* store.snapshot(at(on))).version;
          }).pipe(Effect.scoped),
        );
        yield* serve(on, (store) =>
          Effect.gen(function* () {
            const { editor } = yield* windowOn(on, store, "after");
            expect(editor.client.view().version).toBe(version);
            expect((yield* read(on)(store)).version).toBe(version);
            expect((yield* store.snapshot(at(on))).version).toBe(version);
          }).pipe(Effect.scoped),
        );
      }),
  );

  it.live("saves the file, and opens it as it was answered after a stop", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc", "def"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          editor.type(0, "X", 1);
          editor.type(1, "Y");
          yield* settled(editor);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("aXbc|Ydef");
      expect((yield* serve(on, read(on))).text).toBe("aXbc|Ydef");
    }),
  );

  it.live("says who edits here", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg"]));
      const git = NodePath.join(on.cwd, ".git");
      for (const folder of ["objects", "refs"])
        NodeFS.mkdirSync(NodePath.join(git, folder), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(git, "HEAD"), "ref: refs/heads/main\n");
      NodeFS.writeFileSync(NodePath.join(git, "config"), "[user]\n\tname = Noa Levi\n");
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { authors } = yield* windowOn(on, store, "ada");
          expect(authors).toEqual(["Noa Levi"]);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("shows each window what the other writes, one at a time", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const ada = yield* windowOn(on, store, "ada");
          const ben = yield* windowOn(on, store, "ben");
          ada.editor.type(0, "A ");
          yield* settled(ada.editor);
          ben.editor.type(1, "B ");
          yield* settled(ben.editor);
          const both = ["A Dose 1 mg", "B Text"];
          yield* until(() => ada.editor.texts[1] === both[1]);
          expect([ada.editor.texts, ben.editor.texts]).toEqual([both, both]);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("A Dose 1 mg|B Text");
    }),
  );

  // ── agents ───────────────────────────────────────────────────────────────────────────────

  it.live(
    "saves an explicit review and restores the pending suggestion on undo after restart",
    () =>
      Effect.gen(function* () {
        const on = yield* fixture;
        const file = wordFile([
          '<w:p><w:del w:id="5" w:author="Ada"><w:r><w:delText>10</w:delText></w:r></w:del><w:ins w:id="6" w:author="Ada"><w:r><w:t>20</w:t></w:r></w:ins></w:p>',
        ]);
        NodeFS.writeFileSync(on.file, file);
        const fromDisk = () => readWord(new Uint8Array(NodeFS.readFileSync(on.file)))[0]!;
        const pending = fromDisk().revisions;
        const edit = yield* serve(on, (store) =>
          Effect.gen(function* () {
            const { id, revisions } = (yield* read(on)(store)).paragraphs[0]!;
            expect(revisions).toEqual(pending);
            const conflict = yield* Effect.flip(
              store.edit(at(on), AGENT, [{ op: "replace", paragraph: id, old: "20", new: "30" }], {
                author: "Scient agent",
              }),
            );
            expect(conflict.message).toContain("suggestion");
            expect(fromDisk().revisions).toEqual(pending);
            const review = () =>
              store.edit(
                at(on),
                AGENT,
                [{ op: "review", paragraph: id, revision: revisions[0]!.id, decision: "accept" }],
                { author: "Scient agent" },
              );
            const { result, status } = yield* review();
            expect(status.saved).toBe(true);
            expect((yield* review()).isRepeated).toBe(true);
            expect(fromDisk().revisions).toEqual([]);
            return result.edit!;
          }),
        );
        const undone = yield* serve(on, (store) => store.undo(at(on), AGENT, edit));
        expect(undone.status.saved).toBe(true);
        expect(undone.result.changed[0]!.revisions).toEqual(pending);
        expect(fromDisk().revisions).toEqual(pending);
        const repeated = yield* serve(on, (store) => store.undo(at(on), AGENT, edit));
        expect(repeated.result.changed[0]!.revisions).toEqual(pending);
      }),
  );

  it.live("does not let an agent write over what someone changed after it read", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const pause = yield* typingClock;
          const { editor } = yield* windowOn(on, store, "ada");
          const before = yield* read(on)(store);
          const [dose, text] = before.paragraphs.map(({ id }) => id) as [string, string];
          editor.type(0, "0", 6);
          yield* settled(editor);
          pause();
          const reads = read(on)(store);
          const propose = (old: string) =>
            store.edit(
              at(on),
              AGENT,
              [
                { op: "replace", paragraph: dose, old, new: old.replace("mg", "g") },
                { op: "replace", paragraph: text, old: "Text", new: "Summary" },
              ],
              { author: "Agent" },
            );
          const refused = yield* Effect.flip(propose("1 mg"));
          expect(refused.message).toContain("now reads: Dose 10 mg");
          expect((yield* Effect.flip(propose("10 mg"))).message).toContain("changed since");
          expect(editor.texts).toEqual(["Dose 10 mg", "Text"]);
          yield* reads;
          const { result, status } = yield* propose("10 mg");
          expect(result.changed.map((each) => each.text)).toEqual(["Dose 10 g", "Summary"]);
          // The file has it when the agent hears so.
          expect([status.saved, textIn(on.file)]).toEqual([true, "Dose 10 g|Summary"]);
          yield* until(() => editor.texts[1] === "Summary");
          const undone = yield* store.undo(at(on), AGENT, result.edit!);
          expect(undone.result.changed.map((each) => each.text)).toEqual(["Dose 10 mg", "Text"]);
          const { result: again } = yield* propose("10 mg");
          yield* until(() => editor.texts[1] === "Summary");
          editor.type(1, "A ");
          yield* settled(editor);
          pause();
          const no = yield* Effect.flip(store.undo(at(on), AGENT, again.edit!));
          expect(no.message).toContain("cannot be taken back alone");
          expect(editor.texts).toEqual(["Dose 10 g", "A Summary"]);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("Dose 10 g|A Summary");
    }),
  );

  it.live("takes back a named edit after unrelated typing and a restart exactly once", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Give 10 mg", "סוף"]));
      const edit = yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          const { id } = (yield* read(on)(store)).paragraphs[0]!;
          const { result } = yield* store.edit(
            at(on),
            AGENT,
            [{ op: "replace", paragraph: id, old: "10", new: "20" }],
            { author: "Agent" },
          );
          yield* until(() => editor.texts[0] === "Give 20 mg");
          editor.type(1, "הערה ");
          yield* settled(editor);
          editor.client.save();
          yield* until(() => editor.client.view().status?.saved === true);
          return result.edit!;
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("Give 20 mg|הערה סוף");
      for (const repeated of [false, true]) {
        const undone = yield* serve(on, (store) => store.undo(at(on), AGENT, edit));
        expect(undone.status.saved).toBe(true);
        expect(undone.isRepeated).toBe(repeated);
        expect(undone.result.changed.map((p) => p.text)).toEqual(["Give 10 mg"]);
        expect(textIn(on.file)).toBe("Give 10 mg|הערה סוף");
      }
    }),
  );

  it.live("does nothing for an agent that stopped waiting", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          const { paragraphs } = yield* read(on)(store);
          editor.type(0, "A ");
          yield* settled(editor);
          const had = editor.client.had.have!;
          const { turn } = editor.client.view().opened!.session;
          const before = turn.number!;
          const edit = yield* Effect.forkChild(
            store.edit(
              at(on),
              AGENT,
              [{ op: "replace", paragraph: paragraphs[1]!.id, old: "Text", new: "Gone" }],
              { author: "Agent" },
            ),
          );
          // It is named in the document when it asks for its turn.
          yield* until(() => editor.client.had.have! > had);
          yield* Fiber.interrupt(edit);
          // The turn went to the agent, who had nothing to do, and came back.
          yield* until(() => turn.number !== null && turn.number > before);
          editor.type(1, "B ");
          yield* settled(editor);
          expect(editor.texts).toEqual(["A Dose 1 mg", "B Text"]);
        }).pipe(Effect.scoped),
      );
    }),
  );

  /** Puts `100` for `10`, or a new paragraph after the first one. */
  const ask = (on: Fixture, store: Store, id: string, op: "replace" | "insert", actor = AGENT) =>
    store.edit(
      at(on),
      actor,
      op === "replace"
        ? [{ op, paragraph: id, old: "10", new: "100" }]
        : [{ op, after: id, text: ["New"] }],
      { author: "Agent" },
    );
  it.live.each(["replace", "insert"] as const)(
    "does once what an agent asks for again, and never what it was refused (%s)",
    (op) =>
      Effect.gen(function* () {
        const on = yield* fixture;
        NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg", "Text"]));
        const [done, both] =
          op === "replace"
            ? ["Dose 100 mg|Text", "Dose 100 mg!|Text"]
            : ["Dose 10 mg|New|Text", "Dose 10 mg!|New|Text"];
        yield* serve(on, (store) =>
          Effect.gen(function* () {
            const pause = yield* typingClock;
            const { editor } = yield* windowOn(on, store, "ada");
            const [first] = (yield* read(on)(store)).paragraphs;
            yield* read(on, "agent:2")(store);
            const { id } = first!;
            // Nobody hears what came of the first, and the second is asked for before it is done.
            const lost = yield* Effect.forkChild(ask(on, store, id, op));
            const [one, two] = yield* Effect.all([ask(on, store, id, op), ask(on, store, id, op)], {
              concurrency: 2,
            });
            yield* Fiber.join(lost);
            const later = yield* ask(on, store, id, op);
            expect(textIn(on.file)).toBe(done);
            const names = new Set([one, two, later].map(({ result }) => result.edit));
            expect([names.size, later.isRepeated, later.status.saved, later.superseded]).toEqual([
              1,
              true,
              true,
              [],
            ]);
            // The other agent read what is there no more, and hears so every time.
            if (op === "replace")
              for (let times = 0; times < 2; times += 1)
                expect((yield* Effect.flip(ask(on, store, id, op, "agent:2"))).message).toContain(
                  "changed since",
                );
            yield* until(() => editor.texts.join("|") === done);
            editor.type(0, "!", editor.texts[0]!.length);
            yield* settled(editor);
            pause();
            // What came of it is still told, with what someone made of it since.
            const last = yield* ask(on, store, id, op);
            expect([last.isRepeated, last.superseded.length]).toEqual([
              true,
              op === "replace" ? 1 : 0,
            ]);
            expect((yield* Effect.flip(ask(on, store, id, op, "agent:2"))).message).toContain(
              "changed since",
            );
          }).pipe(Effect.scoped),
        );
        expect(textIn(on.file)).toBe(both);
      }),
  );

  it.live("says of a command that went into the file only as changed since that it did", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg", "Text"]));
      const file = { isSlow: true, writes: 0 };
      const wait = Effect.suspend(() => {
        file.writes += 1;
        return until(() => !file.isSlow);
      });
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { editor } = yield* windowOn(on, store, "ada");
            const { paragraphs } = yield* read(on)(store);
            const { id } = paragraphs[0]!;
            editor.type(1, "A ");
            yield* settled(editor);
            const had = editor.client.had.have!;
            const asked = yield* Effect.forkChild(ask(on, store, id, "replace"));
            yield* until(() => editor.client.had.have! > had);
            // While it waits for a pause her letters begin to go into the file, and that takes long.
            editor.client.save();
            yield* until(() => file.writes === 1);
            yield* until(() => editor.texts[0] === "Dose 100 mg");
            editor.type(0, "5", 7);
            yield* settled(editor);
            file.isSlow = false;
            const first = yield* Fiber.join(asked);
            expect(textIn(on.file)).toBe("Dose 1050 mg|A Text");
            expect(first.result.changed.map(({ text }) => text)).toEqual(["Dose 100 mg"]);
            expect(first.superseded).toEqual([{ id, text: "Dose 1050 mg" }]);
            expect(first.status.saved).toBe(false);
          }).pipe(Effect.scoped),
        wait,
      );
    }),
  );

  /** Hold a real save in progress without waiting for a typing pause. */
  const slowly = Effect.fn("slowly")(function* (on: Fixture) {
    const writing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const wait = Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(release));
    const start = Effect.fn("start")(function* (store: Store) {
      const writer = "agent:writer";
      const { paragraphs } = yield* read(on, writer)(store);
      const save = yield* Effect.forkChild(
        store.edit(
          at(on),
          writer,
          [{ op: "replace", paragraph: paragraphs[1]!.id, old: "Done", new: "A Done" }],
          { author: "Ada" },
        ),
      );
      yield* Deferred.await(writing);
      return Effect.andThen(Deferred.succeed(release, undefined), Fiber.join(save));
    });
    return {
      wait,
      start,
      ask: (store: Store, id: string, actor?: string, path?: string) =>
        store.edit(
          { ...at(on), ...(path !== undefined && { path }) },
          actor ?? AGENT,
          [{ op: "insert", after: id, text: ["Extra"] }],
          { author: "Agent" },
        ),
    };
  });
  it.live("does once what waits for the file while the same agent reads", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      const { wait, start, ask } = yield* slowly(on);
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { id } = (yield* read(on)(store)).paragraphs[0]!;
            const finish = yield* start(store);
            const reads = yield* Effect.forkChild(read(on)(store), { startImmediately: true });
            const asks = yield* Effect.forkChild(ask(store, id), { startImmediately: true });
            yield* finish;
            yield* Fiber.join(reads);
            const first = yield* Fiber.join(asks);
            const again = yield* ask(store, id);
            expect([again.isRepeated, again.result.edit]).toEqual([true, first.result.edit]);
          }),
        wait,
      );
      expect(textIn(on.file)).toBe("One|Extra|A Done");
    }),
  );
  it.live("puts in once more what the agent has read is not in a file that took its place", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { id } = (yield* read(on)(store)).paragraphs[0]!;
          yield* ask(on, store, id, "insert");
          expect(textIn(on.file)).toBe("One|New|Done");
          NodeFS.writeFileSync(on.file, smallFile(["One", "Done!"]));
          expect((yield* ask(on, store, id, "insert")).isRepeated).toBe(true);
          const { paragraphs } = yield* read(on)(store);
          const again = yield* ask(on, store, paragraphs[0]!.id, "insert");
          expect([paragraphs[0]!.id, again.isRepeated]).toEqual([id, false]);
        }),
      );
      expect(textIn(on.file)).toBe("One|New|Done!");
    }),
  );
  it.live("forgets what an agent stopped waiting for before it began", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      const { wait, start, ask } = yield* slowly(on);
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { id } = (yield* read(on)(store)).paragraphs[0]!;
            const finish = yield* start(store);
            const asks = yield* Effect.forkChild(ask(store, id), { startImmediately: true });
            yield* Fiber.interrupt(asks);
            yield* finish;
            expect((yield* ask(store, id)).isRepeated).toBe(false);
          }),
        wait,
      );
      expect(textIn(on.file)).toBe("One|Extra|A Done");
    }),
  );
  it.live("knows an agent's requests by the file, whatever name they give it", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      NodeFS.symlinkSync(on.file, NodePath.join(on.cwd, "same.docx"));
      const { wait, start, ask } = yield* slowly(on);
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { id } = (yield* read(on)(store)).paragraphs[0]!;
            yield* read(on, "agent:2")(store);
            const finish = yield* start(store);
            // Two agents and two names, all of them before the first is done.
            const asks = yield* Effect.forEach(
              [
                [AGENT, "paper.docx"],
                ["agent:2", "same.docx"],
                [AGENT, "same.docx"],
                ["agent:2", "paper.docx"],
              ] as const,
              ([actor, path]) =>
                Effect.forkChild(ask(store, id, actor, path), { startImmediately: true }),
            );
            yield* finish;
            const done = yield* Effect.forEach(asks, (each) => Fiber.join(each));
            const [one, two] = done.map(({ result }) => result.edit);
            expect(one).not.toBe(two);
            expect(done.map(({ result, isRepeated }) => [result.edit, isRepeated])).toEqual([
              [one, false],
              [two, false],
              [one, true],
              [two, true],
            ]);
            expect((yield* ask(store, id, AGENT, "same.docx")).isRepeated).toBe(true);
            // The first agent's edit is not the second one's to take back.
            const undo = store.undo(at(on), "agent:2", one!);
            expect((yield* Effect.flip(undo)).message).toContain("cannot be taken back");
          }),
        wait,
      );
      expect(textIn(on.file)).toBe("One|Extra|Extra|A Done");
    }),
  );
  it.effect("retries a transient file lock without another edit, save or shutdown", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg"]));
      const saved = yield* Deferred.make<void>();
      let attempts = 0;
      const before = Effect.suspend(() =>
        ++attempts === 1
          ? Effect.fail(
              new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
                workspaceRoot: on.cwd,
                relativePath: "paper.docx",
                resolvedPath: on.file,
                operationPath: on.file,
                operation: "atomic-write-file",
                cause: new Error("file locked"),
              }),
            )
          : Effect.void,
      );
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { id } = (yield* read(on)(store)).paragraphs[0]!;
            const first = yield* ask(on, store, id, "replace");
            expect(first.status.saved).toBe(false);
            expect(textIn(on.file)).toBe("Dose 10 mg");
            yield* TestClock.adjust(1_500);
            yield* Deferred.await(saved);
            expect(attempts).toBe(2);
            const { status } = yield* read(on)(store);
            expect(status.saved).toBe(true);
            expect(status.saveProblem).toBeUndefined();
            expect(textIn(on.file)).toBe("Dose 100 mg");
          }),
        before,
        Effect.asVoid(Deferred.succeed(saved, undefined)),
      );
    }),
  );
  it.live("rebuilds a complete journal when the first edits could only reach the DOCX", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg"]));
      const write = realFS.writeSync;
      const restore = () => {
        realFS.writeSync = write;
        NodeModule.syncBuiltinESMExports();
      };
      yield* Effect.addFinalizer(() => Effect.sync(restore));
      realFS.writeSync = ((file: number, data: Uint8Array, at: number, n: number) => {
        if (Buffer.from(data).includes('{"id":')) throw new Error("ENOSPC");
        return write(file, data, at, n);
      }) as typeof write;
      NodeModule.syncBuiltinESMExports();
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { id } = (yield* read(on)(store)).paragraphs[0]!;
          const first = yield* ask(on, store, id, "replace");
          expect(first.status.saved).toBe(true);
          expect(textIn(on.file)).toBe("Dose 100 mg");
          restore();
          yield* read(on)(store);
          yield* ask(on, store, id, "insert");
          expect(readJournal(journalOf(on))?.sound).toBe(true);
        }),
      );
      expect((yield* serve(on, read(on))).text).toBe("Dose 100 mg|New");
    }),
  );
  it.live("never says that an undo is in the file when it did not get there", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg", "Text"]));
      const file = { isBroken: false };
      const before = Effect.suspend(() =>
        file.isBroken
          ? Effect.fail(
              new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
                workspaceRoot: on.cwd,
                relativePath: "paper.docx",
                resolvedPath: on.file,
                operationPath: on.file,
                operation: "atomic-write-file",
                cause: new Error("no room"),
              }),
            )
          : Effect.void,
      );
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { id } = (yield* read(on)(store)).paragraphs[0]!;
            const { edit } = (yield* ask(on, store, id, "replace")).result;
            file.isBroken = true;
            expect((yield* store.undo(at(on), AGENT, edit!)).status.saved).toBe(false);
            yield* read(on)(store);
            file.isBroken = false;
            yield* store.edit(
              at(on),
              AGENT,
              [{ op: "replace", paragraph: id, old: "10 mg", new: "30 mg" }],
              { author: "Agent" },
            );
            const again = yield* store.undo(at(on), AGENT, edit!);
            expect([again.isRepeated, again.status.saved, again.superseded]).toEqual([
              true,
              false,
              [{ id, text: "Dose 30 mg" }],
            ]);
            const other = store.undo(at(on), "agent:2", edit!);
            expect((yield* Effect.flip(other)).message).toContain("cannot be taken back");
          }),
        before,
      );
      expect(textIn(on.file)).toBe("Dose 30 mg|Text");
    }),
  );

  // ── lines that break ─────────────────────────────────────────────────────────────────────

  it.live("takes what was typed while the line was broken, and goes on after a restart", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      const shelf = new TestShelf();
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor, cut, connect } = yield* windowOn(on, store, "ada", shelf);
          editor.type(0, "0", 6);
          yield* settled(editor);
          yield* cut;
          editor.type(0, "0", 7);
          expect((yield* read(on)(store)).text).toBe("Dose 10 mg|Text");
          expect(editor.client.view().isWaiting).toBe(true);
          yield* connect;
          yield* until(() => !editor.client.view().isWaiting);
          expect((yield* read(on)(store)).text).toBe("Dose 100 mg|Text");
          yield* cut;
          editor.type(1, "A ");
          editor.close();
        }).pipe(Effect.scoped),
      );
      expect([shelf.kept.size, textIn(on.file)]).toEqual([1, "Dose 100 mg|Text"]);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ben", shelf);
          yield* settled(editor);
          expect([editor.texts, editor.drafts]).toEqual([["Dose 100 mg", "A Text"], []]);
          expect(shelf.kept.size).toBe(0);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("Dose 100 mg|A Text");
    }),
  );

  it.effect("hands off a disconnected editor's turn before the next writer times out", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Two"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          let had = yield* windowOn(on, store, "w0");
          had.editor.type(0, "a");
          yield* settled(had.editor);
          // The store looks twice a second, so each of these comes at another moment of that.
          for (const [i, wait] of [0, 125, 250, 375].entries()) {
            const next = yield* windowOn(on, store, `w${i + 1}`);
            yield* TestClock.adjust(wait);
            yield* had.cut;
            // Allow 200 ms each way within the client's two-second hold.
            yield* TestClock.adjust(200);
            next.editor.type(1, "b");
            yield* TestClock.adjust(1_600);
            yield* settled(next.editor);
            expect(next.editor.late).toEqual([]);
            had = next;
          }
          expect((yield* read(on)(store)).text).toBe("aOne|bbbbTwo");
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("has once what was answered and never heard, also when the file changed outside", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text", "End"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor, cut, connect, hears } = yield* windowOn(on, store, "ada");
          editor.type(0, "0", 6);
          yield* settled(editor);
          hears.nothing = true;
          const answers = () => readJournal(journalOf(on))!.record.log.length;
          const had = answers();
          editor.type(0, "0", 7);
          yield* until(() => answers() > had);
          const text = Effect.map(read(on, "agent:2")(store), (is) => is.text);
          expect(yield* text).toBe("Dose 100 mg|Text|End");
          NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text", "New text now"]));
          expect(editor.client.view().isWaiting).toBe(true);
          yield* cut;
          // This one never left.
          editor.type(1, "A ");
          hears.nothing = false;
          yield* connect;
          yield* until(() => !editor.client.view().isWaiting);
          yield* until(() => editor.texts[2] === "New text now");
          const { record } = readJournal(journalOf(on))!;
          const disk = new OfficeDocument(record.opening, record.log);
          const now = editor.texts.join("|");
          expect([now, textOf(disk.read())]).toEqual([yield* text, now]);
          disk.destroy();
          expect(editor.texts[0]).toBe("Dose 100 mg");
          // It is in the text or beside it, and never in both or in none.
          expect([now, ...editor.drafts].join("|").split("A ")).toHaveLength(2);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toMatch(/^Dose 100 mg\|(A )?Text\|New text now$/u);
    }),
  );

  it.live("sees a change from outside that comes right after its own write", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg", "Text"]));
      const outside = { isNext: true };
      const written = Effect.sync(() => {
        if (outside.isNext) NodeFS.writeFileSync(on.file, smallFile(["Dose 100 mg", "Text!"]));
        outside.isNext = false;
      });
      const work = (store: Store) =>
        Effect.gen(function* () {
          const { id } = (yield* read(on)(store)).paragraphs[0]!;
          yield* ask(on, store, id, "replace");
          expect((yield* read(on)(store)).text).toBe("Dose 100 mg|Text!");
        });
      yield* serve(on, work, undefined, written);
      expect(textIn(on.file)).toBe("Dose 100 mg|Text!");
    }),
  );

  it.effect("saves the first edit after the file was replaced", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          const autosave = Effect.gen(function* () {
            yield* settled(editor);
            yield* whenVisible(editor, () => editor.client.view().status?.saved === false);
            yield* TestClock.adjust(1_500);
            yield* whenVisible(editor, () => editor.client.view().status?.saved === true);
          });
          editor.type(0, "1");
          yield* autosave;
          expect(textIn(on.file)).toBe("1abc");
          NodeFS.writeFileSync(on.file, smallFile(["Outside"]));
          yield* TestClock.adjust(500);
          yield* whenVisible(editor, () => editor.texts[0] === "Outside");
          editor.type(0, "2");
          yield* autosave;
          expect(textIn(on.file)).toBe("2Outside");
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.effect("keeps what a window left until another one could keep it", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc", "def"]));
      const shelf = new TestShelf();
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const ada = yield* windowOn(on, store, "ada", shelf);
          const ben = yield* windowOn(on, store, "ben", new TestShelf());
          ada.editor.type(0, "X", 3);
          yield* settled(ada.editor);
          yield* ada.cut;
          ada.editor.type(0, "Y", 4);
          ben.editor.type(1, "Z");
          yield* TestClock.adjust(1_500);
          yield* settled(ben.editor);
          ada.editor.close();
          const [left] = shelf.kept.keys();
          shelf.isFull = true;
          const next = yield* windowOn(on, store, "next", shelf);
          yield* whenVisible(next.editor, () => next.editor.drafts.length === 1);
          expect([next.editor.drafts, [...shelf.kept.keys()]]).toEqual([["abcXY"], [left]]);
          yield* whenVisible(next.editor, () => !next.editor.client.view().isKept);
          // Nobody else takes it while this window shows it.
          const other = yield* windowOn(on, store, "other", shelf);
          expect(other.editor.drafts).toEqual([]);
          // This one stops without a word, and the next one has it all the same.
          next.hears.nothing = true;
          yield* next.cut;
          shelf.open.clear();
          const last = yield* windowOn(on, store, "last", shelf);
          yield* whenVisible(last.editor, () => last.editor.drafts.length === 1);
          expect(last.editor.drafts).toEqual(["abcXY"]);
          // With room again it is this window's own.
          shelf.isFull = false;
          last.editor.type(1, "1");
          yield* settled(last.editor);
          expect(last.editor.client.view().isKept).toBe(true);
          expect([shelf.kept.size, shelf.kept.has(left!)]).toEqual([1, false]);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("speaks of full storage only when text stays out of the document", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const shelf = new TestShelf();
          const ada = yield* windowOn(on, store, "ada", shelf);
          const { client: word } = ada.editor;
          let warnings = 0;
          word.subscribe(() => void (warnings += word.view().isKept ? 0 : 1));
          shelf.isFull = true;
          for (const letter of "12") {
            ada.editor.type(0, letter);
            yield* settled(ada.editor);
          }
          expect(warnings).toBe(0);
          yield* ada.cut;
          ada.editor.type(0, "3");
          yield* whenVisible(ada.editor, () => !word.view().isKept);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.effect("says that something was not done when nothing else shows it", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc", "def"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const pause = yield* typingClock;
          const ada = yield* windowOn(on, store, "ada");
          const ben = yield* windowOn(on, store, "ben");
          ada.editor.type(0, "X", 3);
          yield* settled(ada.editor);
          yield* ada.cut;
          // Without a letter in it there is nothing to show beside the paragraph.
          ada.editor.erase(0, 0, 4);
          ben.editor.type(1, "Z");
          yield* TestClock.adjust(1_500);
          yield* settled(ben.editor);
          pause();
          yield* ada.connect;
          yield* whenVisible(ada.editor, () => ada.editor.texts[1] === "Zdef");
          expect([ada.editor.texts[0], ada.editor.drafts]).toEqual(["abcX", []]);
          expect(ada.editor.client.view().refused).toBe("stale");
          ada.editor.erase(0, 0, 1);
          yield* settled(ada.editor);
          expect([ada.editor.texts[0], ada.editor.client.view().refused]).toEqual(["bcX", null]);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("keeps what was typed beside its paragraph when the file is replaced", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["abc", "def"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor, cut, connect } = yield* windowOn(on, store, "ada");
          editor.type(1, "0");
          yield* settled(editor);
          editor.client.save();
          yield* until(() => textIn(on.file) === "abc|0def");
          yield* until(() => editor.client.view().status?.saved === true);
          yield* cut;
          editor.type(0, "X", 3);
          NodeFS.writeFileSync(on.file, smallFile(["abc", "new", "def!"]));
          expect((yield* read(on)(store)).text).toBe("abc|new|def!");
          yield* connect;
          yield* until(() => editor.texts.length === 3);
          expect(editor.drafts).toEqual(["abcX"]);
          editor.type(1, "Y");
          yield* settled(editor);
          expect([editor.texts, editor.drafts]).toEqual([["abc", "Ynew", "def!"], ["abcX"]]);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("abc|Ynew|def!");
    }),
  );

  it.live.each(["closed", "stayed open"])(
    "keeps the text as it was last seen, and not what is in the new file already (%s)",
    (how) =>
      Effect.gen(function* () {
        const on = yield* fixture;
        NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg", "Text", "Third", "End"]));
        const shelf = new TestShelf();
        yield* serve(on, (store) =>
          Effect.gen(function* () {
            const ada = yield* windowOn(on, store, "ada", shelf);
            ada.editor.type(3, "The ");
            yield* settled(ada.editor);
            ada.hears.nothing = true;
            // These are answered, and she never hears that.
            ada.editor.type(1, "Her ");
            ada.editor.type(2, "Her ");
            ada.editor.client.save();
            const all = "Dose 10 mg|Her Text|Her Third|The End";
            yield* until(() => textIn(on.file) === all);
            yield* ada.cut;
            // These never leave.
            ada.editor.erase(0, 5, 7);
            ada.editor.type(0, "25", 5);
            ada.editor.erase(0, 6, 7);
            ada.editor.type(0, "0", 6);
            expect(ada.editor.texts[0]).toBe("Dose 20 mg");
            if (how === "closed") ada.editor.close();
            const now = ["Dose 10 mg", "Her Text", "Her Third one", "The End!"];
            NodeFS.writeFileSync(on.file, smallFile(now));
            expect((yield* read(on)(store)).text).toBe(now.join("|"));
            ada.hears.nothing = false;
            if (how !== "closed") yield* ada.connect;
            const { editor } = how === "closed" ? yield* windowOn(on, store, "next", shelf) : ada;
            yield* until(() => editor.texts[3] === "The End!");
            yield* until(() => editor.drafts.length > 0);
            expect(editor.drafts).toEqual(["Dose 20 mg"]);
            expect(editor.texts).toEqual(now);
          }).pipe(Effect.scoped),
        );
      }),
  );

  it.effect("takes in a file changed outside, and says what did not go in (M3)", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const pause = yield* typingClock;
          const { paragraphs } = yield* read(on)(store);
          const { editor } = yield* windowOn(on, store, "ada");
          editor.type(0, "2", 5);
          yield* settled(editor);
          pause();
          NodeFS.writeFileSync(on.file, smallFile(["Dose 3 mg", "Text!"]));
          // It goes in when she pauses.
          yield* TestClock.adjust(1_500);
          yield* whenVisible(editor, () => editor.texts[1] === "Text!");
          const { text, status, notAdded } = yield* read(on)(store);
          expect([text, status.notAdded]).toEqual(["Dose 21 mg|Text!", 1]);
          expect(notAdded).toMatchObject([
            { kind: "same-words", paraId: paragraphs[0]!.id, mine: "21 mg", theirs: "3 mg" },
          ]);
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("Dose 21 mg|Text!");
    }),
  );

  // ── the journal ──────────────────────────────────────────────────────────────────────────

  it.live("knows a file it had just written when it stopped", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const file = smallFile(["abc"]);
      NodeFS.writeFileSync(on.file, file);
      yield* serve(on, read(on));
      const { log, bytes } = yield* Effect.promise(() => edits(file, [0, "X"]));
      journalEntries(journalOf(on), log);
      journalSaving(journalOf(on), bytes, log.length);
      NodeFS.writeFileSync(on.file, bytes);
      const { text, status } = yield* serve(on, read(on));
      expect([text, status.saved, status.notAdded]).toEqual(["Xabc", true, 0]);
      // Crash recovery finishes the interrupted save once. Subsequent opens are reads.
      const logPath = NodePath.join(journalOf(on), "log.ndjson");
      const settledLog = NodeFS.readFileSync(logPath, "utf8");
      expect((yield* serve(on, read(on))).text).toBe("Xabc");
      expect(NodeFS.readFileSync(logPath, "utf8")).toBe(settledLog);
      expect(readJournal(journalOf(on))?.saving).toBeNull();
    }),
  );

  /**
   * `Dose 100 mg` is saved, typed in two edits, and then the `!` is answered and not saved.
   * `damage` changes the lines of the log.
   */
  const afterDamage = (damage: (lines: string[]) => void) =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const file = smallFile(["Dose 1 mg", "Text"]);
      NodeFS.writeFileSync(on.file, file);
      yield* serve(on, read(on));
      const document = new OfficeDocument(file);
      const journal = journalOf(on);
      yield* Effect.promise(() => insert(document, 0, "0", 6));
      yield* Effect.promise(() => insert(document, 0, "0", 7));
      const saved = document.save();
      const { log } = document.record;
      journalEntries(journal, log.slice(0, 2), log.slice(2));
      journalSaving(journal, saved.bytes, saved.entries);
      journalSaved(journal, saved.bytes, saved.entries);
      NodeFS.writeFileSync(on.file, saved.bytes);
      yield* Effect.promise(() => insert(document, 1, "!", 4));
      journalEntries(journal, document.record.log.slice(saved.entries));
      const path = NodePath.join(journal, "log.ndjson");
      const lines = NodeFS.readFileSync(path, "utf8").trimEnd().split("\n");
      damage(lines);
      NodeFS.writeFileSync(path, `${lines.join("\n")}\n`);
      const first = yield* serve(on, read(on));
      const second = yield* serve(on, read(on));
      return {
        opened: first.text,
        problem: first.status.saveProblem !== undefined,
        later: second.status.saveProblem !== undefined,
        file: textIn(on.file),
        aside: NodeFS.readdirSync(NodePath.dirname(journal)).filter((n) => n.includes(".damaged-"))
          .length,
      };
    });
  const kept = { problem: true, later: true, aside: 1 };
  /** Another digit in the first edit, in a line that still reads well. */
  const otherDigit = (line: string) => {
    const other = line.replace('"insert":"0"', '"insert":"1"');
    expect(other).not.toBe(line);
    return other;
  };
  const isEdit = (line: string) => line.startsWith('{"all"');

  it.live("goes on after a stop with what was answered and not saved", () =>
    Effect.gen(function* () {
      expect(yield* afterDamage(() => {})).toEqual({
        opened: "Dose 100 mg|Text!",
        file: "Dose 100 mg|Text!",
        problem: false,
        later: false,
        aside: 0,
      });
    }),
  );
  it.live.each([
    ["a digit in it became another", (lines) => (lines[2] = otherDigit(lines[2]!))],
    ["a line of it is cut", (lines) => (lines[2] = '{"all":')],
    ["a line of it is gone", (lines) => lines.splice(2, 1)],
    ["two lines of it changed places", (lines) => lines.splice(2, 2, lines[3]!, lines[2]!)],
  ] as Array<[string, (lines: string[]) => void]>)(
    "leaves the file as it is when %s, before the save (F4)",
    ([, damage]) =>
      Effect.gen(function* () {
        const text = "Dose 100 mg|Text";
        const result = yield* afterDamage((lines) => {
          expect(lines.map(isEdit)).toEqual([false, false, true, true, false, false, true]);
          damage(lines);
        });
        expect(result).toEqual({ opened: text, file: text, ...kept });
      }),
  );
  it.live("keeps the saved part when what came after it is damaged", () =>
    Effect.gen(function* () {
      const text = "Dose 100 mg|Text";
      expect(yield* afterDamage((lines) => (lines[6] = '{"all":'))).toEqual({
        opened: text,
        file: text,
        ...kept,
      });
    }),
  );

  it.live.each([
    ["edits that are not in the file", 0, "abc", true],
    ["a file it had just written", null, "abc!", false],
    ["nothing but what is in the file", 1, "abc!", false],
  ] as const)(
    "says so when Scient's first Word editor left %s, and leaves that alone",
    ([, saved, text, isFlagged]) =>
      Effect.gen(function* () {
        const on = yield* fixture;
        const file = smallFile([text]);
        NodeFS.writeFileSync(on.file, file);
        yield* serve(on, read(on));
        const journal = journalOf(on);
        const [folder, name] = [NodePath.dirname(journal), NodePath.basename(journal)];
        const before = NodePath.join(NodePath.dirname(folder), "scient-office", name);
        NodeFS.mkdirSync(before, { recursive: true });
        // Its lines, as it wrote them: an edit was an update of its own format.
        const hash = hashOf(file);
        let sum = "0".repeat(16);
        const lines = [
          { id: "d", opening: hash },
          { saved: 0, hash },
          { all: [{ a: "person:1", b: "person:1", u: "AAAA" }] },
          ...(saved === 0 ? [] : [{ saving: 1, hash }]),
          ...(saved === 1 ? [{ saved: 1, hash }] : []),
        ].map((line) => {
          const json = JSON.stringify(line);
          sum = hashOf(Buffer.from(sum + json)).slice(0, 16);
          return `${json}\t${sum}\n`;
        });
        const log = NodePath.join(before, "log.ndjson");
        NodeFS.writeFileSync(log, lines.join(""));
        for (let times = 0; times < 2; times += 1) {
          const is = yield* serve(on, (store) =>
            Effect.gen(function* () {
              const { editor } = yield* windowOn(on, store, `ada${times}`);
              yield* until(() => editor.client.view().status !== null);
              const { saveProblem } = editor.client.view().status!;
              return { saveProblem, agent: (yield* read(on)(store)).status.saveProblem };
            }).pipe(Effect.scoped),
          );
          expect([is.agent, is.saveProblem?.includes(before) ?? false]).toEqual([
            is.saveProblem,
            isFlagged,
          ]);
        }
        expect([textIn(on.file), NodeFS.readFileSync(log, "utf8")]).toEqual([text, lines.join("")]);
      }),
  );

  it.live("drops a torn command as a whole", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const file = smallFile(["Dose 1 mg", "Text"]);
      NodeFS.writeFileSync(on.file, file);
      yield* serve(on, read(on));
      const { log } = yield* Effect.promise(() => edits(file, [0, "X"]));
      journalEntries(journalOf(on), log);
      const path = NodePath.join(journalOf(on), "log.ndjson");
      const whole = NodeFS.readFileSync(path);
      NodeFS.writeFileSync(path, whole.subarray(0, whole.length - 20));
      const { text, status } = yield* serve(on, read(on));
      expect([text, status.saveProblem]).toEqual(["Dose 1 mg|Text", undefined]);
      expect(textIn(on.file)).toBe("Dose 1 mg|Text");
    }),
  );

  it.live("tells nobody of an answer the journal does not hold, and goes on showing that", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose 1 mg", "Text"]));
      const write = NodeFS.writeSync;
      const room = () => {
        realFS.writeSync = write;
        NodeModule.syncBuiltinESMExports();
      };
      yield* Effect.addFinalizer(() => Effect.sync(room));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          editor.type(1, "A");
          yield* settled(editor);
          // The disk takes a part of each edit and then no more.
          realFS.writeSync = ((file: number, data: Uint8Array, at: number, n: number) => {
            if (!Buffer.from(data).includes('{"all"')) return write(file, data, at, n);
            if (at > 0) throw new Error("ENOSPC");
            return write(file, data, 0, 12);
          }) as typeof write;
          NodeModule.syncBuiltinESMExports();
          editor.type(0, "0", 6);
          editor.client.save();
          yield* until(() => textIn(on.file) === "Dose 10 mg|AText");
          expect((yield* read(on)(store)).status.saveProblem).toContain("ENOSPC");
          expect(editor.client.view().isWaiting).toBe(true);
        }).pipe(Effect.scoped),
      );
      const again = yield* serve(on, read(on));
      expect(again.text).toBe("Dose 10 mg|AText");
      expect(again.status.saveProblem).toBeDefined();
      room();
      // With room again, the next save ends it.
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada");
          editor.type(0, "B");
          yield* settled(editor);
        }).pipe(Effect.scoped),
      );
      const last = yield* serve(on, read(on));
      expect([last.text, last.status.saveProblem]).toEqual(["BDose 10 mg|AText", undefined]);
    }),
  );
});

describe("Word recovery after replacement", () => {
  // The client tests cover shortening a number offline in both window states.
  // These cases need a real server acknowledgement or an edit after replacement.
  const cases = [
    { final: "10", outside: "25", latest: "25", partial: true },
    { final: "20", outside: "10", latest: "20", partial: false },
    { final: "20", outside: "20", latest: "30", partial: false },
  ];
  const dose = (value: string) => "Dose " + value + " mg";
  it.live.each(cases.flatMap((c) => ["closed", "stayed"].map((how) => ({ ...c, how }))))(
    "$how with 10 corrected to $final, replacement $outside now $latest",
    ({ final, outside, latest, partial, how }) =>
      Effect.gen(function* () {
        const on = yield* fixture;
        NodeFS.writeFileSync(on.file, smallFile([dose("10"), "End"]));
        const shelf = new TestShelf();
        yield* serve(on, (store) =>
          Effect.gen(function* () {
            const ada = yield* windowOn(on, store, "ada", shelf);
            ada.editor.type(1, "The ");
            yield* settled(ada.editor);
            if (partial) {
              ada.hears.nothing = true;
              ada.editor.erase(0, 5, 7);
              ada.editor.type(0, "25", 5);
            }
            ada.editor.client.save();
            const held = partial ? "25" : "10";
            yield* until(() => textIn(on.file) === dose(held) + "|The End");
            // Wait for the original save to finish before replacing the file.
            yield* read(on)(store);
            yield* ada.cut;
            ada.editor.erase(0, 5, 5 + held.length);
            ada.editor.type(0, final, 5);
            expect(ada.editor.texts[0]).toBe(dose(final));
            if (how === "closed") ada.editor.close();
            const now = [dose(outside), "The End!"];
            NodeFS.writeFileSync(on.file, smallFile(now));
            const loaded = yield* read(on)(store);
            expect(loaded.text).toBe(now.join("|"));
            if (outside !== latest) {
              const result = yield* store.edit(
                at(on),
                AGENT,
                [{ op: "replace", paragraph: loaded.paragraphs[0]!.id, old: outside, new: latest }],
                { author: "Agent" },
              );
              expect(result.status.saved).toBe(true);
            }
            expect(textIn(on.file)).toBe(dose(latest) + "|The End!");
            ada.hears.nothing = false;
            if (how !== "closed") yield* ada.connect;
            const { editor } = how === "closed" ? yield* windowOn(on, store, "next", shelf) : ada;
            yield* until(() => editor.texts[1] === "The End!");
            expect(editor.texts[0]).toBe(dose(latest));
            expect(editor.drafts).toEqual(latest === final ? [] : [dose(final)]);
          }).pipe(Effect.scoped),
        );
      }),
  );
});

describe("Word file identity", () => {
  it.live("saves to the original document if its first alias is redirected", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      const alias = NodePath.join(on.cwd, "same.docx");
      NodeFS.symlinkSync(on.file, alias);
      const address = { cwd: on.cwd, path: "same.docx" };
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { id } = (yield* store.read(address, AGENT, (all) => all)).paragraphs[0]!;
          yield* read(on)(store);
          const other = NodePath.join(on.cwd, "copy.docx");
          NodeFS.copyFileSync(on.file, other);
          NodeFS.unlinkSync(alias);
          NodeFS.symlinkSync(other, alias);
          const edits = [{ op: "insert" as const, after: id, text: ["Extra"] }];
          const first = yield* store.edit(at(on), AGENT, edits, { author: "Agent" });
          const again = yield* store.edit(at(on), AGENT, edits, { author: "Agent" });
          expect(first.status.saved).toBe(true);
          expect([again.isRepeated, textIn(alias), textIn(on.file)]).toEqual([
            true,
            "One|Done",
            "One|Extra|Done",
          ]);
        }),
      );
    }),
  );

  const insert = (id: string) => [{ op: "insert" as const, after: id, text: ["Extra"] }];
  // The look for the file misses it first, and then the save after that look.
  it.effect.each([
    { back: "before the save", misses: 1 },
    { back: "after a failed save", misses: 2 },
  ])("never says both saved and moved when its folder is back $back", ({ misses }) =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const [papers, moved] = ["papers", "moved"].map((name) => NodePath.join(on.cwd, name)) as [
        string,
        string,
      ];
      const file = NodePath.join(papers, "a.docx");
      NodeFS.mkdirSync(papers);
      NodeFS.writeFileSync(file, smallFile(["One", "Done"]));
      const { realpath } = NodeFS.promises;
      const { writeSync } = realFS;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          NodeFS.promises.realpath = realpath;
          realFS.writeSync = writeSync;
          NodeModule.syncBuiltinESMExports();
        }),
      );
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada", undefined, "papers/a.docx");
          editor.type(0, "Her ");
          yield* settled(editor);
          const heard: Array<string> = [];
          editor.client.subscribe(() => {
            const status = editor.client.view().status;
            heard.push(`${status?.saved ? "saved" : "unsaved"}, ${status?.problem ?? "fine"}`);
          });
          const documentId = editor.client.had.documentId!;
          // Something else makes the store say how it is while it still notes the save.
          const noted = yield* Deferred.make<void>();
          yield* Deferred.await(noted).pipe(
            Effect.andThen(store.send({ clientId: "ada", documentId, said: [] })),
            Effect.forkScoped({ startImmediately: true }),
          );
          realFS.writeSync = ((
            file: number,
            data: Uint8Array,
            at: number,
            n: number,
            to?: number,
          ) => {
            const written = writeSync(file, data, at, n, to);
            if (Buffer.from(data).includes('{"saved":')) Deferred.doneUnsafe(noted, Effect.void);
            return written;
          }) as typeof writeSync;
          let missed = 0;
          NodeFS.promises.realpath = (async (...args: Parameters<typeof realpath>) => {
            try {
              return await realpath(...args);
            } catch (cause) {
              if (++missed === misses) NodeFS.renameSync(moved, papers);
              throw cause;
            }
          }) as typeof realpath;
          NodeModule.syncBuiltinESMExports();
          NodeFS.renameSync(papers, moved);
          editor.client.save();
          yield* whenVisible(editor, () => heard.includes("unsaved, moved"));
          // Its turn comes after the save that failed.
          if (misses === 2) editor.client.save();
          yield* whenVisible(editor, () => heard.some((status) => status.startsWith("saved")));
          expect(heard).not.toContain("saved, moved");
          expect(missed).toBe(misses);
        }).pipe(Effect.scoped),
      );
      expect(textIn(file)).toBe("Her One|Done");
    }),
  );

  it.effect("keeps the warning of an edit that missed the journal during a save", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      const { writeSync } = realFS;
      const restore = Effect.sync(() => {
        realFS.writeSync = writeSync;
        NodeModule.syncBuiltinESMExports();
      });
      yield* Effect.addFinalizer(() => restore);
      const [writing, goOn] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const { editor } = yield* windowOn(on, store, "ada");
            const status = () => editor.client.view().status;
            editor.type(0, "Her ");
            yield* settled(editor);
            editor.client.save();
            yield* Deferred.await(writing);
            realFS.writeSync = ((file: number, data: Uint8Array, at: number, n: number) => {
              if (Buffer.from(data).includes('{"id":')) throw new Error("ENOSPC");
              return writeSync(file, data, at, n);
            }) as typeof writeSync;
            NodeModule.syncBuiltinESMExports();
            editor.type(1, "Not ");
            yield* whenVisible(editor, () => status()?.problem === "not-written");
            yield* Deferred.succeed(goOn, undefined);
            yield* whenVisible(editor, () => status()?.saveMs !== undefined);
            expect(status()).toMatchObject({ saved: false, problem: "not-written" });
            yield* restore;
          }).pipe(Effect.scoped),
        Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(goOn)),
      );
      expect(textIn(on.file)).toBe("Her One|Not Done");
    }),
  );

  it.live("does not save to a copy that its folder leads to by now", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const [papers, moved, copies] = ["papers", "moved", "copies"].map((name) =>
        NodePath.join(on.cwd, name),
      ) as [string, string, string];
      for (const folder of [papers, copies]) {
        NodeFS.mkdirSync(folder);
        NodeFS.writeFileSync(NodePath.join(folder, "a.docx"), smallFile(["One", "Done"]));
      }
      const address = { cwd: on.cwd, path: "papers/a.docx" };
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "ada", undefined, address.path);
          // It goes elsewhere while her letters are not saved yet.
          editor.type(0, "Her ");
          yield* settled(editor);
          NodeFS.renameSync(papers, moved);
          NodeFS.symlinkSync(copies, papers);
          editor.client.save();
          yield* until(() => editor.client.view().status?.saveProblem !== undefined);
          expect(editor.client.view().status).toMatchObject({ saved: false, problem: "moved" });
          // Once it is back, they go in.
          NodeFS.unlinkSync(papers);
          NodeFS.renameSync(moved, papers);
          editor.client.save();
          yield* until(() => editor.client.view().status?.saved === true);
          expect(editor.client.view().status).not.toHaveProperty("problem");
          expect(editor.client.view().status?.saveMs).toBeGreaterThanOrEqual(0);
        }).pipe(Effect.scoped),
      );
      expect([papers, copies].map((folder) => textIn(NodePath.join(folder, "a.docx")))).toEqual([
        "Her One|Done",
        "One|Done",
      ]);
    }),
  );
  it.live("saves by a name that stays, also in a project that is a link itself", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["One", "Done"]));
      NodeFS.symlinkSync("paper.docx", NodePath.join(on.cwd, "same.docx"));
      const project = NodePath.join(on.base, "link");
      NodeFS.symlinkSync(on.cwd, project);
      const address = { cwd: project, path: "same.docx" };
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { id } = (yield* store.read(address, AGENT, (all) => all)).paragraphs[0]!;
          const { status } = yield* store.edit(address, AGENT, insert(id), { author: "Agent" });
          expect(status.saved).toBe(true);
          expect(
            (yield* store.edit(at(on), AGENT, insert(id), { author: "Agent" })).isRepeated,
          ).toBe(true);
        }),
      );
      expect(textIn(on.file)).toBe("One|Extra|Done");
      expect(NodeFS.lstatSync(NodePath.join(on.cwd, "same.docx")).isSymbolicLink()).toBe(true);
    }),
  );
  it.live("does not open what a link leads to outside the project, open there or not", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const other = NodePath.join(on.base, "other");
      NodeFS.mkdirSync(other);
      NodeFS.writeFileSync(NodePath.join(other, "a.docx"), smallFile(["Theirs"]));
      NodeFS.symlinkSync(NodePath.join(other, "a.docx"), on.file);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          for (let times = 0; times < 2; times += 1) {
            expect((yield* Effect.flip(read(on)(store))).message).toContain("outside the project");
            yield* store.read({ cwd: other, path: "a.docx" }, AGENT, (all) => all);
          }
        }),
      );
    }),
  );
});

const decodeEditReceipt = Schema.decodeUnknownEffect(Schema.Struct({ edit: Schema.String }));

const wordToolsFor = Effect.fn("wordToolsFor")(function* (
  on: Fixture,
  store: Store,
  project = "test",
  settings: Partial<ServerSettings> = {},
) {
  const resolver = workspaceResolverForTest(
    new Map([[on.cwd, { projectId: project, scope: workspaceScopeForTest(project, on.cwd) }]]),
  );
  const workspace = yield* resolver.resolveWorkspaceRoot(on.cwd);
  const tools = yield* ScientOfficeToolkit.pipe(Effect.provide(ScientOfficeToolkitHandlersLive));
  const broker = yield* Layer.build(
    DocumentBroker.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
  return (
    name: "scient_word_context" | "scient_word_read" | "scient_word_edit" | "scient_word_undo",
    args: Schema.Json,
    thread = "test",
  ) =>
    tools.handle(name, args).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((items) => items.at(-1)!.encodedResult),
      Effect.provide(broker),
      Effect.provideService(OfficeStore.OfficeStore, store),
      Effect.provide(ServerSettingsService.layerTest(settings)),
      Effect.provideService(WorkspaceBindingResolver, resolver),
      Effect.provideService(AgentInvocationContext, {
        environmentId: workspace.binding.environmentId,
        threadId: ThreadId.make(thread),
        providerSessionId: "word",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["documents:build"] as const),
        issuedAt: 1,
        workspace,
      }),
    );
});

describe("Word save status", () => {
  it.live("says the file is behind before it answers the edit", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["Dose"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor, events } = yield* windowOn(on, store, "ada");
          yield* until(() => editor.client.view().status?.saved === true);
          events.length = 0;
          editor.type(0, "X");
          yield* until(() => events.some(({ _tag }) => _tag === "answers"));
          yield* until(() => textIn(on.file).includes("X"));
          const isBehind = (event: OfficeEvent) => event._tag === "status" && !event.status.saved;
          const holdsEdit = (event: OfficeEvent) =>
            event._tag === "answers" && event.entries.some((entry) => entry.includes("effects"));
          expect(events.findIndex(isBehind)).toBeGreaterThanOrEqual(0);
          expect(events.findIndex(isBehind)).toBeLessThan(events.findIndex(holdsEdit));
        }).pipe(Effect.scoped),
      );
    }),
  );
});

describe("Word tools in usage reports", () => {
  it.live(
    "names why an edit was refused, and an edit the file does not have, without its text",
    () =>
      Effect.gen(function* () {
        const on = yield* fixture;
        const path = NodePath.basename(on.file);
        NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg and 10 ml"]));
        let locked = false;
        const refuseWrite = () =>
          locked
            ? Effect.fail(
                new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
                  workspaceRoot: on.cwd,
                  relativePath: path,
                  resolvedPath: on.file,
                  operationPath: on.file,
                  operation: "atomic-write-file",
                  cause: new Error("file locked"),
                }),
              )
            : Effect.void;
        yield* serve(
          on,
          (store) =>
            Effect.gen(function* () {
              const word = yield* wordToolsFor(on, store);
              const off = yield* wordToolsFor(on, store, "test", { wordEditingEnabled: false });
              const paragraph = readWord(NodeFS.readFileSync(on.file))[0]!.id;
              const facts = (
                tools: typeof word,
                edit: { readonly old: string; readonly new: string },
              ) => {
                const note: ToolFailureFacts = {};
                return tools("scient_word_edit", { path, paragraph, ...edit }).pipe(
                  Effect.asVoid,
                  Effect.catch(noteToolFailure),
                  Effect.provideService(ToolFailureNote, note),
                  Effect.as(note),
                );
              };
              const stale = yield* facts(word, { old: "10 mg", new: "12 mg" });
              yield* word("scient_word_read", { path });
              const ambiguous = yield* facts(word, { old: "10", new: "12" });
              const missing = yield* facts(word, { old: "SECRET", new: "12" });
              expect([
                stale,
                ambiguous,
                missing,
                yield* facts(off, { old: "10 mg", new: "12 mg" }),
              ]).toEqual(
                [
                  ["word_stale", "input"],
                  ["word_quote_ambiguous", "input"],
                  ["word_quote_missing", "input"],
                  ["word_editing_off", "environment"],
                ].map(([failureClass, failureOwner]) => ({
                  tag: "ScientOfficeToolError",
                  failureClass,
                  failureOwner,
                })),
              );
              expect(yield* facts(word, { old: "10 mg", new: "12 mg" })).toEqual({});
              locked = true;
              const unsaved = yield* facts(word, { old: "12 mg", new: "14 mg" });
              expect(unsaved).toEqual({ failureClass: "word_not_saved" });
            }).pipe(Effect.scoped),
          Effect.suspend(refuseWrite),
        );
      }),
  );
});

describe("Word editing turned off", () => {
  it.live("refuses an agent's edit and undo, still reads, and changes nothing in the file", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const path = NodePath.basename(on.file);
      NodeFS.writeFileSync(on.file, smallFile(["Dose 10 mg"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const allowed = yield* wordToolsFor(on, store);
          const off = yield* wordToolsFor(on, store, "test", { wordEditingEnabled: false });
          const paragraph = readWord(NodeFS.readFileSync(on.file))[0]!.id;
          yield* allowed("scient_word_read", { path });
          const edited = yield* allowed("scient_word_edit", {
            path,
            paragraph,
            old: "10",
            new: "12",
          });
          expect(textIn(on.file)).toBe("Dose 12 mg");
          const { edit } = yield* decodeEditReceipt(edited);
          const before = NodeFS.readFileSync(on.file);
          expect(yield* off("scient_word_read", { path })).toMatchObject({
            paragraphs: [{ text: "Dose 12 mg" }],
          });
          for (const request of [
            off("scient_word_edit", { path, paragraph, old: "12", new: "14" }),
            off("scient_word_undo", { path, edit }),
          ])
            expect(yield* Effect.flip(Effect.asVoid(request))).toMatchObject({
              message: expect.stringMatching(/This request changed nothing.*earlier request may/u),
            });
          expect(NodeFS.readFileSync(on.file)).toEqual(before);
        }).pipe(Effect.scoped),
      );
    }),
  );
});

describe("Word selection edits", () => {
  const path = "paper.docx";
  const sentence = "במחקר MRI נכללו 118 משתתפים מתוך 118 שנסקרו.";
  const open = Effect.fn("selectionEditor")(function* (
    on: Fixture,
    store: Store,
    clientId = "ada",
    file = path,
  ) {
    const window = yield* windowOn(on, store, clientId, undefined, file);
    const { editor } = window;
    const paragraph = readWord(NodeFS.readFileSync(NodePath.join(on.cwd, file)))[0]!.id;
    const show = (offset: number, update: Partial<WordPanel> = {}) =>
      store.send({
        clientId,
        documentId: editor.client.had.documentId!,
        panel: {
          threadId: "test",
          visible: true,
          pending: false,
          waitingDrafts: 0,
          selection: {
            version: editor.client.view().version!,
            text: "118",
            model: [offset, offset + 3],
            from: { paragraph, offset },
            to: { paragraph, offset: offset + 3 },
          },
          ...update,
        },
      });
    return { ...window, paragraph, show };
  });
  const decodeContext = Schema.decodeUnknownEffect(WordContextResult);
  const getSelection = Effect.fn("getSelection")(function* (
    call: Effect.Success<ReturnType<typeof wordToolsFor>>,
    filter: Schema.Json = {},
  ) {
    const { documents } = yield* decodeContext(yield* call("scient_word_context", filter));
    return documents.find((d) => d.path === path)?.editors[0]?.selection;
  });
  const refused = <A, E>(request: Effect.Effect<A, E>) => Effect.flip(Effect.asVoid(request));
  const expectSelectionRefusal = (error: unknown) =>
    expect(error).toMatchObject({
      message: expect.stringMatching(
        /no new edit.*scient_word_context.*selection\.handle.*never.*search/iu,
      ),
    });

  it.live("edits the selected duplicate in the visible file exactly once and undoes it", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const other = NodePath.join(on.cwd, "other.docx");
      const bytes = smallFile([sentence]);
      for (const file of [on.file, other]) NodeFS.writeFileSync(file, bytes);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const call = yield* wordToolsFor(on, store);
          const hidden = yield* open(on, store, "ben", "other.docx");
          const visible = yield* open(on, store);
          yield* hidden.show(sentence.indexOf("118"), { visible: false });
          for (const offset of [sentence.lastIndexOf("118"), sentence.indexOf("118")]) {
            yield* visible.show(offset);
            const selection = yield* getSelection(call);
            expect(selection).toMatchObject({ handle: expect.any(String), text: "118" });
            const args = { selection: selection!.handle!, new: "126" };
            // Both requests have the same identity. The optional path only confirms the handle.
            const bare = call("scient_word_edit", args);
            const withPath = call("scient_word_edit", { ...args, path });
            const [edit, retry] =
              offset === sentence.lastIndexOf("118") ? [withPath, bare] : [bare, withPath];
            const before = NodeFS.readFileSync(on.file);
            for (const wrong of [
              "other.docx",
              "./paper.docx",
              "Paper.docx",
              on.file,
              "paper.docx ",
            ])
              yield* refused(call("scient_word_edit", { ...args, path: wrong }));
            expect(NodeFS.readFileSync(on.file)).toEqual(before);
            const [first, second] = yield* Effect.all([edit, edit], { concurrency: 2 });
            const receipt = yield* decodeEditReceipt(first);
            const expected = sentence.slice(0, offset) + "126" + sentence.slice(offset + 3);
            for (const result of [first, second])
              expect(result).toMatchObject({
                path,
                saved: true,
                edit: receipt.edit,
                changed: [{ id: visible.paragraph, text: expected }],
              });
            yield* until(() => visible.editor.texts[0] === expected);
            expect(textIn(on.file)).toBe(expected);
            expect(hidden.editor.texts).toEqual([sentence]);
            expect(new Uint8Array(NodeFS.readFileSync(other))).toEqual(bytes);
            yield* call("scient_word_read", { path });
            expectSelectionRefusal(
              yield* refused(call("scient_word_edit", { ...args, path: "other.docx" })),
            );
            expect(yield* retry).toMatchObject({ repeated: true, saved: true, edit: receipt.edit });
            expectSelectionRefusal(
              yield* refused(call("scient_word_edit", { ...args, new: "127" })),
            );
            expect(yield* call("scient_word_undo", { path, edit: receipt.edit })).toMatchObject({
              saved: true,
              changed: [{ text: sentence }],
            });
            yield* until(() => visible.editor.texts[0] === sentence);
            expect(textIn(on.file)).toBe(sentence);
          }
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("refuses ambiguous, foreign and mixed requests without restricting ordinary edits", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const other = NodePath.join(on.cwd, "other.docx");
      const bytes = smallFile([sentence, "Unrelated"]);
      for (const file of [on.file, other]) NodeFS.writeFileSync(file, bytes);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const call = yield* wordToolsFor(on, store);
          const foreign = yield* wordToolsFor(on, store, "another-project");
          const first = yield* open(on, store);
          const second = yield* open(on, store, "ben", "other.docx");
          yield* first.show(sentence.indexOf("118"));
          const selection = (yield* getSelection(call))!.handle!;
          const args = { selection, new: "126" };
          const edit = call("scient_word_edit", args);
          expect((yield* getSelection(call))!.handle).toBe(selection);
          yield* refused(foreign("scient_word_edit", args));
          yield* refused(call("scient_word_edit", args, "another-thread"));
          for (const extra of [
            { paragraph: first.paragraph },
            { old: "118" },
            { occurrence: 2 },
            { edits: [{ op: "delete", paragraph: first.paragraph }] },
            { dependsOn: [first.paragraph] },
            { suggest: true },
          ])
            expectSelectionRefusal(
              yield* refused(call("scient_word_edit", { ...args, path, ...extra })),
            );
          expectSelectionRefusal(yield* refused(call("scient_word_edit", { selection })));
          expectSelectionRefusal(
            yield* refused(call("scient_word_edit", { selection, new: "one\ntwo" })),
          );
          expectSelectionRefusal(
            yield* refused(call("scient_word_edit", { ...args, selection: "made-up" })),
          );
          yield* second.show(sentence.lastIndexOf("118"));
          expect((yield* getSelection(call, { path }))!.handle).toBeUndefined();
          yield* refused(edit);
          yield* second.show(0, { visible: false });
          expect(new Uint8Array(NodeFS.readFileSync(on.file))).toEqual(bytes);
          const paragraph = readWord(bytes)[1]!.id;
          const general = { path, paragraph, old: "Unrelated", new: "Revised" };
          yield* refused(call("scient_word_edit", general));
          yield* call("scient_word_read", { path });
          expect(yield* call("scient_word_edit", general)).toMatchObject({ saved: true });
          // Identical range and text, but even an unrelated edit changes the captured version.
          yield* refused(edit);
          expect(textIn(on.file)).toBe(sentence + "|Revised");
          expect(new Uint8Array(NodeFS.readFileSync(other))).toEqual(bytes);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("invalidates moved, pending, unsupported and disconnected selections", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const bytes = smallFile([sentence]);
      NodeFS.writeFileSync(on.file, bytes);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const call = yield* wordToolsFor(on, store);
          const { show, paragraph, editor, cut, connect } = yield* open(on, store);
          const offset = sentence.lastIndexOf("118");
          const capture = Effect.gen(function* () {
            yield* show(offset);
            const selection = (yield* getSelection(call))!.handle!;
            return call("scient_word_edit", { selection, new: "126" });
          });
          const moved = yield* capture;
          yield* show(sentence.indexOf("118"));
          yield* refused(moved);
          const legacy = {
            from: { paragraph, offset },
            to: { paragraph, offset: offset + 3 },
            version: editor.client.view().version!,
            text: "118",
          };
          const partial = {
            ...legacy,
            to: { paragraph, offset: offset + 2 },
            model: [offset, offset + 2] as const,
            text: "11",
          };
          for (const update of [
            { visible: false },
            { pending: true },
            { waitingDrafts: 1 },
            { selection: legacy },
            { selection: { ...legacy, model: [0, 3] as const } },
            { selection: partial },
            { selection: { ...partial, text: "22" } },
          ]) {
            const edit = yield* capture;
            yield* show(offset, update);
            expect((yield* getSelection(call))?.handle).toBeUndefined();
            yield* refused(edit);
          }
          const disconnected = yield* capture;
          yield* cut;
          yield* refused(disconnected);
          yield* connect;
          yield* whenVisible(editor, () => editor.client.view().version !== null);
          yield* show(offset);
          yield* refused(disconnected);
          expect(new Uint8Array(NodeFS.readFileSync(on.file))).toEqual(bytes);
        }).pipe(Effect.scoped),
      );
    }),
  );

  it.live("checks a new panel before handing the writer's turn to an already queued edit", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile([sentence, "Draft"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const call = yield* wordToolsFor(on, store);
          const { show, editor, hears } = yield* open(on, store);
          editor.type(1, "My ");
          yield* settled(editor);
          yield* show(sentence.indexOf("118"));
          const selection = (yield* getSelection(call))!.handle!;
          const { documentId, have } = editor.client.had;
          const gave = editor.client.view().opened!.session.turn.number!;
          // Hold the editor's automatic reply until the journal shows the agent is waiting.
          hears.nothing = true;
          const waiting = yield* Effect.forkChild(
            refused(call("scient_word_edit", { selection, new: "126" })),
          );
          yield* until(() => readJournal(journalOf(on))!.record.log.length > have!);
          yield* store.send({
            clientId: "ada",
            documentId: documentId!,
            panel: { visible: true, pending: true, waitingDrafts: 0, threadId: "test" },
            said: [JSON.stringify({ turn: { gave } })],
          });
          expectSelectionRefusal(yield* Fiber.join(waiting));
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe(sentence + "|My Draft");
    }),
  );

  it.live("allows only one racing replacement and retries a failed save after disconnect", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile([sentence]));
      const locked = new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
        workspaceRoot: on.cwd,
        relativePath: path,
        resolvedPath: on.file,
        operationPath: on.file,
        operation: "atomic-write-file",
        cause: new Error("file locked"),
      });
      let writable = false;
      yield* serve(
        on,
        (store) =>
          Effect.gen(function* () {
            const call = yield* wordToolsFor(on, store);
            const { show, cut } = yield* open(on, store);
            yield* show(sentence.indexOf("118"));
            const selection = (yield* getSelection(call))!.handle!;
            const race = (replacement: string) => {
              const request = call("scient_word_edit", { selection, new: replacement });
              return Effect.match(request, {
                onSuccess: (done) => ({ done, request, replacement }),
                onFailure: (error) => {
                  expect(error).toMatchObject({ message: expect.stringContaining("selection") });
                  return null;
                },
              });
            };
            const results = yield* Effect.all([race("126"), race("135")], { concurrency: 2 });
            const winners = results.filter((entry) => entry !== null);
            expect(winners).toHaveLength(1);
            const { done, request, replacement } = winners[0]!;
            const receipt = yield* decodeEditReceipt(done);
            expect(done).toMatchObject({ saved: false, saveProblem: expect.any(String) });
            expect(textIn(on.file)).toBe(sentence);
            yield* cut;
            writable = true;
            expectSelectionRefusal(
              yield* refused(
                call("scient_word_edit", { selection, new: replacement, path: "./paper.docx" }),
              ),
            );
            expect(textIn(on.file)).toBe(sentence);
            expect(yield* request).toMatchObject({
              saved: true,
              repeated: true,
              edit: receipt.edit,
            });
            expect(textIn(on.file)).toBe(sentence.replace("118", replacement));
          }).pipe(Effect.scoped),
        Effect.suspend(() => (writable ? Effect.void : Effect.fail(locked))),
      );
    }),
  );
});

describe("Word tool batches", () => {
  it.live("reads exact targets, guards the entire batch and preserves retry and undo", () =>
    Effect.gen(function* () {
      const on = yield* fixture;
      const file = smallFile(["A pending", "B pending", "C pending", "שלום | **pending**"]);
      NodeFS.writeFileSync(on.file, file);
      const [a, b, c, d] = readWord(file).map((p) => p.id);
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const call = yield* wordToolsFor(on, store);
          const path = "paper.docx";
          const readRows = (filter: Record<string, Schema.Json>) =>
            call("scient_word_read", { path, compact: true, ...filter });
          const batch = (ids: string[]) => ({
            op: "replaceAcross",
            paragraphs: ids,
            old: "pending",
            new: "complete",
          });
          const change = (...edits: Schema.Json[]) => call("scient_word_edit", { path, edits });
          const refusal = (...edits: Schema.Json[]) => Effect.flip(Effect.asVoid(change(...edits)));
          expect(
            yield* readRows({ query: ["b pending", "A PENDING", "B pending", "שלום"] }),
          ).toMatchObject({
            total: 3,
            paragraphs: [
              [a, "A pending"],
              [b, "B pending"],
              [d, "שלום | **pending**"],
            ],
          });
          const one = { path, paragraph: d!, old: " | ", new: "" };
          const refuseSingle = (args: Schema.Json) =>
            Effect.flip(Effect.asVoid(call("scient_word_edit", args)));
          expect(yield* refuseSingle({ ...one, edits: [batch([a!])] })).toMatchObject({
            message: expect.stringContaining("either"),
          });
          expect(yield* refuseSingle({ path, paragraph: d!, old: " | " })).toMatchObject({
            message: expect.stringContaining("paragraph, old and new"),
          });
          expect(yield* refuseSingle({ ...one, dependsOn: [c!] })).toMatchObject({
            message: expect.stringContaining("not read"),
          });
          expect(yield* readRows({ query: " | " })).toMatchObject({
            paragraphs: [[d, "שלום | **pending**"]],
          });
          expect(new Uint8Array(NodeFS.readFileSync(on.file))).toEqual(file);
          const insertion = { op: "insert", text: ["Extra"] };
          for (const anchors of [{}, { before: a!, after: b! }]) {
            expect(yield* refusal({ ...insertion, ...anchors })).toMatchObject({
              message: expect.stringContaining("before or after"),
            });
          }
          const pair = [a!, b!];
          expect(yield* refusal(batch([a!, c!]))).toMatchObject({
            message: expect.stringContaining("not read"),
          });
          expect(yield* refusal(batch([a!, a!]))).toMatchObject({
            message: expect.stringContaining("only once"),
          });
          expect(
            yield* refusal(batch(Array.from({ length: 100 }, (_, n) => String(n))), batch(pair)),
          ).toMatchObject({ message: expect.stringContaining("100 edits") });
          expect(new Uint8Array(NodeFS.readFileSync(on.file))).toEqual(file);
          const single = { ...one, dependsOn: [a!] };
          const receipt = yield* decodeEditReceipt(yield* call("scient_word_edit", single));
          expect(textIn(on.file)).toBe("A pending|B pending|C pending|שלום**pending**");
          expect(yield* call("scient_word_edit", single)).toMatchObject({
            saved: true,
            edit: receipt.edit,
            repeated: true,
          });
          yield* call("scient_word_undo", { path, edit: receipt.edit });
          yield* readRows({ ids: pair });
          const anchors = [
            { ...insertion, before: a! },
            { ...insertion, after: b! },
          ];
          const inserted = yield* decodeEditReceipt(yield* change(...anchors));
          expect(yield* change(...anchors)).toMatchObject({ ...inserted, repeated: true });
          expect(textIn(on.file)).toBe(
            "Extra|A pending|B pending|Extra|C pending|שלום | **pending**",
          );
          yield* call("scient_word_undo", { path, edit: inserted.edit });
          yield* readRows({ ids: pair });
          const first = yield* change(batch(pair));
          expect(first).toMatchObject({ saved: true, edit: expect.any(String) });
          const { edit } = yield* decodeEditReceipt(first);
          expect(yield* change(batch(pair))).toMatchObject({ saved: true, edit, repeated: true });
          expect(yield* readRows({ ids: [b!, a!, a!] })).toMatchObject({
            total: 2,
            paragraphs: [
              [a, "A complete"],
              [b, "B complete"],
            ],
          });
          expect(yield* call("scient_word_undo", { path, edit })).toMatchObject({ saved: true });
          expect(yield* readRows({ ids: pair, query: "B pending" })).toMatchObject({
            total: 1,
            paragraphs: [[b, "B pending"]],
          });
          yield* readRows({ ids: pair });
          expect(
            yield* call("scient_word_edit", { path, edits: [batch(pair)], suggest: true }),
          ).toMatchObject({ saved: true });
          expect(yield* readRows({ view: "changes" })).toMatchObject({
            total: 2,
            paragraphs: [
              [a, "A complete", { revisions: expect.any(Array) }],
              [b, "B complete", { revisions: expect.any(Array) }],
            ],
          });
        }).pipe(Effect.scoped),
      );
      expect(textIn(on.file)).toBe("A complete|B complete|C pending|שלום | **pending**");
    }),
  );
});

describe("Word page inspection", () => {
  it.live("requires the same live version through delivery and reuses only a matching image", () =>
    Effect.gen(function* () {
      const invocation = {
        environmentId: EnvironmentId.make("test"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "word",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["documents:build"] as const),
        issuedAt: 1,
      };
      const on = yield* fixture;
      NodeFS.writeFileSync(on.file, smallFile(["First"]));
      yield* serve(on, (store) =>
        Effect.gen(function* () {
          const { editor } = yield* windowOn(on, store, "human");
          const { version } = yield* store.snapshot(at(on));
          const query = { path: "paper.docx", version, pages: [1] };
          let requests = 0;
          const broker = yield* DocumentBroker.DocumentHostBroker;
          const ready = yield* Deferred.make<void>();
          const events = yield* broker.connect({
            clientId: "docx",
            environmentId: invocation.environmentId,
            supportedOperations: ["documentWordView"],
          });
          yield* Stream.runForEach(events, (event) =>
            Effect.gen(function* () {
              if (event.type === "connected") {
                yield* Deferred.succeed(ready, undefined);
                return;
              }
              requests++;
              const { request } = event;
              if (request.operation !== "documentWordView") return;
              const data =
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
              if (request.input.mode === "original") {
                editor.type(0, "Edited ");
                yield* settled(editor);
              }
              yield* broker.respond({
                clientId: "docx",
                connectionId: event.connectionId,
                requestId: request.requestId,
                ok: true,
                result: {
                  pages: [{ page: 1, width: 1, height: 1 }],
                  pageCount: 2,
                  notices: [],
                  images: request.input.layoutOnly ? [] : [{ mediaType: "image/png", data }],
                },
              });
            }),
          ).pipe(Effect.forkScoped);
          yield* Deferred.await(ready);
          const first = yield* viewWord(on.cwd, query);
          expect(first.cached).toBe(false);
          const delivered = (result: typeof first) => {
            const lifted = liftScientToolImages(
              new McpSchema.CallToolResult({ structuredContent: result, content: [] }),
            );
            // Strict clients validate the JSON that remains after extracting image blocks.
            const schema = ScientOfficeToolkit.tools.scient_word_view.successSchema;
            expect(Schema.is(schema)(lifted.structuredContent)).toBe(true);
            expect(lifted.structuredContent).not.toHaveProperty("images");
            return lifted.content.map((c) => c.type);
          };
          expect(delivered(first)).toEqual(["text", "image"]);
          yield* windowOn(on, store, "second");
          expect((yield* viewWord(on.cwd, query)).cached).toBe(true);
          const report = (pending: boolean) =>
            store.send({
              clientId: "human",
              documentId: editor.client.had.documentId!,
              panel: { visible: true, pending, waitingDrafts: 0, threadId: invocation.threadId },
            });
          yield* report(true);
          expect((yield* Effect.flip(viewWord(on.cwd, query))).message).toMatch(/synchronized/);
          yield* report(false);
          expect(requests).toBe(1);
          const location = yield* viewWord(on.cwd, { ...query, layoutOnly: true });
          expect(delivered(location)).toEqual(["text"]);
          expect(location.cached).toBe(true);
          expect((yield* viewWord(on.cwd, query)).images).toHaveLength(1);
          expect((yield* Effect.flip(viewWord(on.cwd, { ...query, pages: [2] }))).message).toMatch(
            /not returned/,
          );
          expect(
            (yield* Effect.flip(viewWord(on.cwd, { ...query, mode: "original" }))).message,
          ).toMatch(/draft changed/);
          expect((yield* Effect.flip(viewWord(on.cwd, query))).message).toMatch(/draft changed/);
          expect(requests).toBe(3);
          const fresh = yield* viewWord(on.cwd, { path: query.path });
          expect(fresh.version).not.toBe(version);
          expect(fresh.cached).toBe(false);
        }).pipe(
          Effect.scoped,
          Effect.provideService(OfficeStore.OfficeStore, store),
          Effect.provideService(AgentInvocationContext, invocation),
          Effect.provide(
            DocumentBroker.layer.pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        ),
      );
    }),
  );
  it("suggests one targeted inspection after layout changes and skips simple copyedits", () => {
    const typo = { op: "replace" as const, paragraph: "p1", old: "teh", new: "the" };
    expect(inspectionHint([typo], [])).toBeUndefined();
    expect(inspectionHint([typo, { ...typo, paragraph: "p2", new: "שלום" }], [])).toMatchObject({
      around: "p2",
    });
    expect(
      inspectionHint([{ op: "comment", paragraph: "p1", text: "test", comment: "check" }], []),
    ).toBeUndefined();
    expect(inspectionHint([{ op: "setStyle", paragraph: "p1", style: "Title" }], [])).toMatchObject(
      { around: "p1" },
    );
  });
});
