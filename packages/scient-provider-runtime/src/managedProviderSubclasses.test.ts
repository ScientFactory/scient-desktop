// @effect-diagnostics nodeBuiltinImport:off -- Tests exercise the package's private filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveReviewedAntigravityArtifact } from "./antigravityManifest.ts";
import { resolveReviewedDroidArtifact } from "./droidManifest.ts";
import { resolveReviewedGrokArtifact } from "./grokManifest.ts";
import { ManagedAntigravityRuntime } from "./managedAntigravityRuntime.ts";
import { ManagedDroidRuntime } from "./managedDroidRuntime.ts";
import { ManagedGrokRuntime } from "./managedGrokRuntime.ts";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

// The shared lifecycle is owned by managedProviderRuntime.test.ts. These rows check what each
// single-binary subclass adds: its reviewed artifact's checksum algorithm.
// regression: fd84026972 feat(provider): add managed Antigravity integration
// regression: 9f813b1745 test(provider-lifecycle): characterize existing behavior
const providers = [
  {
    name: "Droid",
    directory: "droid",
    makeRuntime: (
      root: string,
      dependencies?: ConstructorParameters<typeof ManagedDroidRuntime>[1],
    ) => new ManagedDroidRuntime(root, dependencies),
    resolve: resolveReviewedDroidArtifact,
    algorithm: "sha256",
  },
  {
    name: "Antigravity",
    directory: "antigravity",
    makeRuntime: (
      root: string,
      dependencies?: ConstructorParameters<typeof ManagedAntigravityRuntime>[1],
    ) => new ManagedAntigravityRuntime(root, dependencies),
    resolve: resolveReviewedAntigravityArtifact,
    algorithm: "sha512",
  },
  {
    name: "Grok",
    directory: "grok",
    makeRuntime: (
      root: string,
      dependencies?: ConstructorParameters<typeof ManagedGrokRuntime>[1],
    ) => new ManagedGrokRuntime(root, dependencies),
    resolve: resolveReviewedGrokArtifact,
    algorithm: "sha512",
  },
] as const;

describe.each(providers)(
  "Managed$name Runtime",
  ({ makeRuntime, resolve, algorithm, directory }) => {
    const reviewed = () => {
      const artifact = resolve({ platform: "darwin", arch: "arm64" });
      expect(artifact).toBeDefined();
      return artifact!;
    };
    const temporaryRoot = async () => {
      const root = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), `scient-${directory}-runtime-`),
      );
      temporaryRoots.push(root);
      return root;
    };

    it("never activates a binary whose checksum does not match", async () => {
      const artifact = reviewed();
      const runtime = makeRuntime(await temporaryRoot(), {
        download: async ({ destination }) => {
          await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
          await NodeFSP.writeFile(destination, "tampered", { flag: "wx" });
        },
        verify: async () => {
          throw new Error(`${algorithm} mismatch`);
        },
      });

      await expect(
        runtime.install({ artifact, signal: new AbortController().signal }),
      ).rejects.toThrow(`${algorithm} mismatch`);
      expect((await runtime.status(artifact)).installed).toBe(false);
      expect(await runtime.readState()).toBeUndefined();
    });
  },
);
