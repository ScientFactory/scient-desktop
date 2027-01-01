import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { askedForLibrary } from "./getPaper.ts";
import { initializeScientProject } from "@scientfactory/project-init";
import { importScientSource } from "@scientfactory/scient-sources/store";
import * as FileSystem from "effect/FileSystem";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { userRunInvocation } from "../accounts/checkAccounts.ts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScientSourcesBackend } from "../sources/SourcesBackend.ts";

const invocationWith = (capabilities: ReadonlyArray<"accounts" | "sources:write">) => ({
  ...userRunInvocation(ThreadId.make("thread-fixture"), EnvironmentId.make("env-fixture")),
  capabilities: new Set(capabilities),
});

it.effect("files an agent's paper in the Library only with the Sources write grant", () =>
  Effect.gen(function* () {
    const paper = { doi: "10.1/x" };
    const allowed = invocationWith(["accounts", "sources:write"]);
    const restricted = invocationWith(["accounts"]);
    for (const input of [paper, { ...paper, addToLibrary: true }]) {
      expect(
        yield* askedForLibrary("/project", input).pipe(
          Effect.provideService(AgentInvocationContext, restricted),
        ),
      ).toEqual({
        asked: paper,
        note: "This conversation may save PDFs in papers/ but cannot change the Library.",
      });
      expect(
        yield* askedForLibrary("/project", input).pipe(
          Effect.provideService(AgentInvocationContext, allowed),
        ),
      ).toEqual({ asked: { ...paper, library: true } });
    }
    expect(
      yield* askedForLibrary("/project", { ...paper, addToLibrary: false }).pipe(
        Effect.provideService(AgentInvocationContext, allowed),
      ),
    ).toEqual({ asked: paper });
  }),
);

it.effect("files a requested paper only in a live sublibrary with write access", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-paper-get-" });
    yield* Effect.promise(() => initializeScientProject({ root }));
    const { updateNestedLibrary } = yield* Effect.promise(
      () => import("@scientfactory/scient-sources/project-pins"),
    );
    const change = { name: "Course", parent: "." };
    const libraryId = yield* Effect.promise(() => updateNestedLibrary(root, change));
    const ask = (write: boolean) =>
      askedForLibrary(root, { doi: "10.1/x", libraryId }).pipe(
        Effect.provideService(
          AgentInvocationContext,
          invocationWith(write ? ["accounts", "sources:write"] : ["accounts"]),
        ),
        Effect.provideService(ScientSourcesBackend, "library"),
      );
    expect(yield* ask(true)).toEqual({ asked: { doi: "10.1/x", libraryId, library: true } });
    expect((yield* ask(false)).asked).toEqual({ doi: "10.1/x" });
    yield* Effect.promise(() =>
      updateNestedLibrary(root, { ...change, id: libraryId, remove: true }),
    );
    expect(yield* ask(true).pipe(Effect.flip)).toMatchObject({
      message: expect.stringContaining("existing sublibrary"),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("attaches to a named source at its current revision, or says it is missing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-paper-get-" });
    yield* Effect.promise(() => initializeScientProject({ root }));
    const { record } = yield* Effect.promise(() =>
      importScientSource({
        root,
        operationId: "op-fixture",
        candidate: {
          sourceKey: "named",
          type: "article",
          customType: null,
          title: "A named source",
          creators: [],
          issuedRaw: null,
          issuedYear: null,
          identifiers: [],
          abstract: null,
          containerTitle: null,
          publisher: null,
          volume: null,
          issue: null,
          pages: null,
          language: null,
          url: null,
          tags: [],
          externalReferences: [],
          fieldProvenance: [],
          pdfAvailable: false,
          pdfFileName: null,
          pdfAttachmentCount: 0,
        },
      }),
    );
    const ask = (sourceId: string, addToLibrary?: boolean) =>
      askedForLibrary(root, { doi: "10.1/x", sourceId, addToLibrary }).pipe(
        Effect.provideService(
          AgentInvocationContext,
          invocationWith(["accounts", "sources:write"]),
        ),
        Effect.provideService(ScientSourcesBackend, "project"),
      );
    expect(yield* ask(record!.sourceId)).toEqual({
      asked: { doi: "10.1/x", source: { sourceId: record!.sourceId, expectedRevision: 1 } },
    });
    expect(yield* ask(record!.sourceId, false)).toEqual({ asked: { doi: "10.1/x" } });
    expect(yield* ask("source_missing")).toEqual({
      missing: "There is no source source_missing in this project's Library.",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
