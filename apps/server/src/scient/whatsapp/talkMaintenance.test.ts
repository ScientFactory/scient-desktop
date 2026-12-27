import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ServerConfig from "../../config.ts";
import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { filePublicationTestHelper } from "../workspace/fileExchange.testkit.ts";
import { makeMaintenance, sourceText } from "./talkMaintenance.ts";
import { consolidate, type Note } from "./talkMemory.ts";

const helper = await filePublicationTestHelper();
const files = WorkspaceFileSystem.layer.pipe(
  Layer.provide(Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void })),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
);
const platform = Layer.merge(NodeServices.layer, NodeCrypto.layer);
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const route = {
  projectId: ProjectId.make("p"),
  threadId: ThreadId.make("t"),
  permissions: "full-access",
  provider: "codex",
  worktree: null,
};
const scopes = ["a", "b"].map((id) => ({
  id,
  route: { ...route, threadId: ThreadId.make(id) },
  chat: id,
}));
const note: Note = {
  id: "1",
  text: "private quote",
  source: "run-1",
  pinned: false,
  kind: "preference",
  signal: "brief",
  at: 1,
};
const threads = {
  select: (id: string) =>
    Effect.succeed({
      id: ThreadId.make(id),
      projectId: route.projectId,
      worktreePath: null,
    } as OrchestrationV2ThreadShell),
  delegationStatus: () => Effect.succeed(new Map([["run-2", "failed" as const]])),
};
const test = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "wa-daily-" }));
  const file = (name: string) => path.join(root, name + ".md");
  const source =
    "# Preferences\n- Use 24-hour time.\n- Display hours in 24h format.\n- password 123456\n";
  yield* fs.writeFileString(file("MEMORY"), source);
  yield* fs.writeFileString(file("FOLLOWUPS"), "# Follow-ups\n- [x] Closed\n- [ ] Verify report\n");
  yield* fs.writeFileString(file("AGENTS"), "Do not edit");
  let calls = 0;
  const control = Layer.mock(TextGeneration)({
    generateTranscriptionPostProcessing: (input) =>
      Effect.sync(() => {
        calls++;
        assert.isFalse(input.allowFallback);
        assert.deepStrictEqual(input.modelSelection, selection);
        assert.notInclude(input.prompt, "private quote");
        assert.notInclude(input.prompt, "Closed");
        assert.notInclude(input.prompt, "123456");
        assert.include(input.prompt, "24-hour time");
        return {
          transcription: JSON.stringify([
            { first: 0, second: 1, relation: "duplicate" },
            { first: 0, second: 2, relation: "conflict" },
            { first: 1, second: 12, relation: "correction" },
          ]),
        };
      }),
  });
  const env = Layer.merge(files, control).pipe(
    Layer.provide(
      ServerConfig.layerTest(root, root, helper ? { filePublicationHelperPath: helper } : {}),
    ),
  );
  yield* Effect.gen(function* () {
    const service = yield* makeMaintenance;
    const privateWrites: string[] = [];
    const memory = {
      read: (id: string) =>
        Effect.succeed(
          id === "a"
            ? [note, { ...note, kind: "follow-up" as const, source: "run-2", id: "2" }]
            : [note],
        ),
      write: (id: string, notes: readonly Note[]) =>
        Effect.sync(() => {
          assert.equal(notes[1]?.delegation, "failed");
          privateWrites.push(id);
        }),
    };
    const prepare = (digest?: string) =>
      service.prepare(root, selection, digest, scopes, memory, threads);
    const result = yield* prepare();
    assert.lengthOf(result.writes, 2);
    yield* service.publish(result, memory);
    assert.deepStrictEqual(privateWrites, ["a"]);
    const contents = yield* fs.readFileString(file("MEMORY"));
    assert.equal(sourceText(contents), source);
    assert.include(contents, "Prefer short replies");
    assert.include(contents, "Possible duplicate on lines 2 and 3");
    assert.notInclude(contents, "private quote");
    assert.notInclude(contents, "conflict");
    assert.equal(yield* fs.readFileString(file("AGENTS")), "Do not edit");
    assert.isFalse(yield* fs.exists(file("LESSONS")));
    assert.include(yield* fs.readFileString(file("FOLLOWUPS")), "verify on lines 3.");
    const next = yield* prepare(result.digest);
    assert.deepStrictEqual(next.writes, []);
    assert.equal(calls, 1);
    const single = yield* service.prepare(
      root,
      selection,
      result.digest,
      [scopes[0]!, { ...scopes[1]!, chat: "a" }],
      memory,
      threads,
    );
    assert.notInclude(single.writes[0]!.contents, "Prefer short replies");
    const edited = contents.replace("Prefer short replies", "Owner edit");
    yield* fs.writeFileString(file("MEMORY"), edited);
    yield* Effect.flip(service.publish(single, memory));
    assert.equal(yield* fs.readFileString(file("MEMORY")), edited);
    yield* Effect.flip(prepare());
    assert.equal(sourceText(contents + "- Added later\n"), source + "- Added later\n");
  }).pipe(Effect.provide(env));
});
it.effect("checks exact tasks and publishes only guarded, attributable workspace sections", () =>
  test.pipe(Effect.scoped, Effect.provide(platform)),
);
it.effect("keeps cross-chat signals opt-in, finite and separate from commitments", () =>
  Effect.gen(function* () {
    const rows = [{ request: "I prefer brief answers", at: 1, runId: RunId.make("r1") }];
    const pick = { index: 0, quote: rows[0]!.request, kind: "preference", signal: "brief" };
    const json = JSON.stringify([pick]);
    assert.isUndefined((yield* consolidate([], rows, json))[0]?.signal);
    assert.equal((yield* consolidate([], rows, json, true))[0]?.signal, "brief");
    assert.isUndefined(
      (yield* consolidate([], rows, JSON.stringify([{ ...pick, kind: "follow-up" }]), true))[0]
        ?.signal,
    );
    yield* Effect.flip(
      consolidate([], rows, JSON.stringify([{ ...pick, signal: "private data" }]), true),
    );
  }),
);
