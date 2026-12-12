// @effect-diagnostics nodeBuiltinImport:off -- Tests exercise the package's private filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveReviewedAntigravityArtifact } from "./antigravityManifest.ts";
import { resolveReviewedDroidArtifact } from "./droidManifest.ts";
import { resolveReviewedGrokArtifact } from "./grokManifest.ts";
import {
  ManagedAntigravityRuntime,
  ManagedDroidRuntime,
  ManagedGrokRuntime,
} from "./managedRuntimes.ts";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

// regression: fd84026972 feat(provider): add managed Antigravity integration
// regression: 9f813b1745 test(provider-lifecycle): characterize existing behavior
const providers = [
  {
    name: "Droid",
    Runtime: ManagedDroidRuntime,
    resolve: resolveReviewedDroidArtifact,
    algorithm: "sha256",
  },
  {
    name: "Antigravity",
    Runtime: ManagedAntigravityRuntime,
    resolve: resolveReviewedAntigravityArtifact,
    algorithm: "sha512",
  },
  {
    name: "Grok",
    Runtime: ManagedGrokRuntime,
    resolve: resolveReviewedGrokArtifact,
    algorithm: "sha512",
  },
] as const;

describe.each(providers)("Managed$name Runtime", ({ Runtime, resolve, algorithm }) => {
  it("never activates a binary whose checksum does not match", async () => {
    const artifact = resolve({ platform: "darwin", arch: "arm64" });
    expect(artifact?.checksum.algorithm).toBe(algorithm);
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-runtime-"));
    temporaryRoots.push(root);
    const runtime = new Runtime(root, {
      download: async ({ destination }) => {
        await NodeFSP.writeFile(destination, "tampered", { flag: "wx" });
      },
    });

    await expect(
      runtime.install({ artifact: artifact!, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ failureClass: "checksum" });
    expect((await runtime.status(artifact!)).installed).toBe(false);
    expect(await runtime.readState()).toBeUndefined();
  });
});
