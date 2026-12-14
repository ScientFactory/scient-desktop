import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";
import { makePodcastModelAssetHandler } from "./PodcastModelAssets.ts";

const getPath = vi.hoisted(() => vi.fn<() => string>());
vi.mock("electron", () => ({ app: { getPath }, net: {} }));

it.effect("removing a narrator clears interrupted downloads only for its own assets", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profile = yield* fs.makeTempDirectoryScoped();
    getPath.mockReturnValue(profile);
    const folder = path.join(profile, "speech-models", "kitten", "models-v1");
    yield* fs.makeDirectory(folder, { recursive: true });
    const suffix = ".00000000-0000-4000-8000-000000000001.partial";
    for (const name of ["voices.npz" + suffix, "other" + suffix, "voices.npz.notes.partial"])
      yield* fs.writeFileString(path.join(folder, name), "partial");
    const url = new URL("https://localhost/_scient/podcast-assets/models/kitten");
    const handle = makePodcastModelAssetHandler(fs, path);
    const response = yield* Effect.promise(() =>
      handle(
        new Request(url, { method: "DELETE", headers: { "X-Scient-Podcast-Download": "1" } }),
        url,
      ),
    );
    expect(response.status).toBe(204);
    expect((yield* fs.readDirectory(folder)).sort()).toEqual([
      "other" + suffix,
      "voices.npz.notes.partial",
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
