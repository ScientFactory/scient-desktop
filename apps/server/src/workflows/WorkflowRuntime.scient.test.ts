import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { WorkflowDefinitionFiles } from "@t3tools/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as Workflows from "./Workflows.ts";

const encodeFiles = Schema.encodeSync(WorkflowDefinitionFiles);

it.effect("Scient and legacy workflows register together in a saved file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const runtime = yield* WorkflowRuntime.make(
      Effect.succeed(() => Layer.succeed(Workflows.Workflows, Workflows.disabled)),
      directory,
      Effect.succeed(false),
    );
    const definitions = Context.get(runtime, WorkflowRuntime.WorkflowDefinitions);
    const saved = yield* definitions.save(
      "mixed.ts",
      `const { workflow } = Scient;
       workflow("current", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
       T3.workflow("legacy", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);`,
    );
    assert.deepEqual(saved.problems, []);
    const result = encodeFiles(yield* definitions.read);
    assert.deepEqual(result.files[0]?.workflows, ["current@1", "legacy@1"]);
    assert.isTrue(result.scientApi);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
