import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(T3ProjectFileLoader.layer),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-project-favicon-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(layerTest)("ProjectFaviconResolverLive (Scient)", (it) => {
  // A cloned project's favicon arrives after its first lookup missed.
  it.effect("clears a cached miss when clone completion adds a favicon", () =>
    Effect.gen(function* () {
      const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir;
      const unrelated = yield* makeTempDir;
      expect(yield* resolver.resolvePath(cwd)).toBeNull();
      expect(yield* resolver.resolvePath(unrelated)).toBeNull();
      yield* writeTextFile(cwd, "favicon.svg", "<svg>cloned</svg>");
      yield* writeTextFile(unrelated, "favicon.svg", "<svg>unrelated</svg>");
      expect(yield* resolver.resolvePath(cwd)).toBeNull();
      yield* resolver.invalidate(cwd);
      expect(yield* resolver.resolvePath(cwd)).toBe(path.join(cwd, "favicon.svg"));
      expect(yield* resolver.resolvePath(unrelated)).toBeNull();
    }),
  );
});
