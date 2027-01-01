import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { inspectScientProject } from "@scientfactory/project-init";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../../config.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { ProjectCloneTracker } from "../../project/ProjectCloneTracker.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService, ProjectInvalidError } from "../../project/ProjectService.ts";
import { makeTalkHome } from "./talkHome.ts";

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layer = (base: string) =>
  Layer.merge(RuntimeLayer.layerProjectService, ProjectStore.layer).pipe(
    Layer.provide(Layer.mock(ProjectCloneTracker)({ discard: () => Effect.void })),
    Layer.provide(
      Layer.mock(ProjectEnrichmentService)({
        invalidate: () => Effect.void,
        getAvailable: () =>
          Effect.succeed({
            repositoryIdentity: null,
            faviconPath: null,
            repositoryIdentityResolved: true,
          }),
      }),
    ),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(base, base)),
    Layer.provideMerge(platform),
  );
it.effect(
  "keeps the assistant and edited instructions across reconnects and isolates accounts and same-name projects",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "wa-home-" });
      yield* Effect.gen(function* () {
        const projectService = yield* ProjectService;
        const unrelated = yield* projectService.create({
          projectId: ProjectId.make("mine"),
          commandId: CommandId.make("mine"),
          title: "WhatsApp",
          workspaceRoot: path.join(base, "mine"),
          createWorkspaceRootIfMissing: true,
        });
        const home = yield* makeTalkHome;
        assert.isUndefined(yield* home.lookup("phone-a"));
        const id = yield* home.ensure("phone-a");
        assert.notEqual(id, unrelated.id);
        const thread = ThreadId.make("assistant");
        yield* home.remember("phone-a", id, thread);
        const saved = yield* home.lookup("phone-a");
        assert.equal(saved?.threadId, thread);
        const root = saved!.workspaceRoot;
        assert.equal(
          (yield* Effect.promise(() => inspectScientProject(root))).state,
          "initialized",
        );
        const file = path.join(root, "AGENTS.md");
        for (const name of ["MEMORY.md", "LESSONS.md", "FOLLOWUPS.md"])
          assert.isTrue(yield* fs.exists(path.join(root, name)));
        assert.include(yield* fs.readFileString(path.join(root, "PROJECT.md")), "from your phone");
        assert.include(yield* fs.readFileString(file), "scient_project_list");
        assert.include(yield* fs.readFileString(file), "scient_thread_send");
        assert.equal(yield* fs.readFileString(path.join(root, "CLAUDE.md")), "@AGENTS.md\n");
        yield* fs.writeFileString(file, "Personal preferences");
        const again = yield* makeTalkHome;
        assert.equal(yield* again.ensure("phone-a"), id);
        assert.equal((yield* again.lookup("phone-a"))?.threadId, thread);
        assert.equal(yield* fs.readFileString(file), "Personal preferences");
        assert.isUndefined(yield* again.lookup("phone-b"));
        const settings = {
          storeId: "store",
          checkpoint: "1",
          chat: "phone-a",
          self: "phone-a",
          since: 1,
          notify: false,
          threadId: thread,
          seen: [],
          sent: [],
          jobs: [],
          answered: [],
        };
        yield* home.setOff("phone-a", settings);
        assert.isTrue(yield* again.isOff("phone-a"));
        assert.deepEqual(yield* again.stateBefore("phone-a"), settings);
        assert.isFalse(yield* again.isOff("phone-b"));
        yield* again.setOff("phone-a");
        assert.isTrue(yield* home.isOff("phone-a"));
        assert.isUndefined(yield* home.stateBefore("phone-a"));
        yield* again.clearOff("phone-a");
        assert.isFalse(yield* home.isOff("phone-a"));
        assert.notEqual(yield* again.ensure("phone-b"), id);
        const config = yield* ServerConfig.ServerConfig;
        const managed = path.join(config.baseDir, "projects");
        const bindings = path.join(config.stateDir, "whatsapp-assistants");
        for (const name of yield* fs.readDirectory(bindings)) {
          const record = path.join(bindings, name);
          const text = yield* fs.readFileString(record);
          if (text.includes(id))
            yield* fs.writeFileString(record, text.replace(',"guidanceVersion":2', ""));
        }
        // The upgrade recognizes the exact shipped v1 file, regardless of today's project starter.
        const project = path.join(root, "PROJECT.md");
        yield* fs.writeFileString(
          project,
          `# WhatsApp

<!--
This is a starting point for the project's living context, not a finished specification.
Build it gradually from the user's conversations, relevant project materials, and confirmed decisions.
Use real, supported information; do not guess or fill sections for completeness. Leave unknowns open, and distinguish assumptions from established facts when useful.
Keep it concise and useful. The structure is flexible: sections may be added, removed, renamed, or rearranged.
Remove guidance comments as they are replaced by meaningful project content.
-->

## Purpose

<!-- Why does this project exist? What is it trying to create, understand, or accomplish? -->

## Current focus

<!-- What matters most at the present stage? -->

## Context

<!-- Add only useful materials, references, decisions, constraints, and working assumptions. -->

## Open questions

<!-- What remains unresolved, uncertain, or likely to change? -->

## Continuation notes

<!-- Add only durable information needed to continue well. Do not turn this into a running activity log. -->
`,
        );
        yield* fs.writeFileString(path.join(root, "LESSONS.md"), "My lessons");
        yield* fs.remove(path.join(root, "MEMORY.md"));
        yield* home.upgrade("phone-b");
        assert.isFalse(yield* fs.exists(path.join(root, "MEMORY.md")));
        yield* home.upgrade("phone-a");
        assert.include(yield* fs.readFileString(project), "from your phone");
        assert.equal(yield* fs.readFileString(file), "Personal preferences");
        assert.equal(yield* fs.readFileString(path.join(root, "LESSONS.md")), "My lessons");
        assert.include(
          yield* fs.readFileString(path.join(root, "AGENTS.suggested.md")),
          "scient_project_list",
        );
        yield* fs.remove(path.join(root, "MEMORY.md"));
        yield* home.upgrade("phone-a");
        assert.isFalse(yield* fs.exists(path.join(root, "MEMORY.md")));
        const before = yield* fs.readDirectory(managed);
        const failure = new ProjectInvalidError({ projectId: id, detail: "test failure" });
        for (const commit of [false, true]) {
          const failing = yield* makeTalkHome.pipe(
            Effect.provideService(ProjectService, {
              ...projectService,
              create: (input) =>
                (commit ? projectService.create(input) : Effect.void).pipe(
                  Effect.andThen(Effect.fail(failure)),
                ),
            }),
          );
          yield* Effect.flip(failing.ensure("phone-c"));
          const candidate = yield* again.lookup("phone-c");
          if (commit) {
            assert.isDefined(candidate);
            assert.isTrue(yield* fs.exists(path.join(candidate!.workspaceRoot, "AGENTS.md")));
          } else {
            assert.isUndefined(candidate);
            assert.deepStrictEqual(yield* fs.readDirectory(managed), before);
          }
        }
        assert.isFalse(yield* fs.exists(path.join(unrelated.workspaceRoot, "AGENTS.md")));
      }).pipe(Effect.provide(layer(base)));
    }).pipe(Effect.scoped, Effect.provide(platform)),
);
