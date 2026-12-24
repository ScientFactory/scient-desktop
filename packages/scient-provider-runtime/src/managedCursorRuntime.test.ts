// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the package's private filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveReviewedCursorArtifact } from "./cursorManifest.ts";
import { ManagedCursorRuntime } from "./managedRuntimes.ts";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("ManagedCursorRuntime", () => {
  it("retains active and previous replacement receipts across restart and failed replacement", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-cursor-lineage-"));
    temporaryRoots.push(root);
    const policy = resolveReviewedCursorArtifact({ platform: "darwin", arch: "arm64" })!;
    const a = policy.version;
    const b = `${a.split("-")[0]}-1111111`;
    const artifact = {
      ...policy,
      version: b,
      supersedes: [a],
      url: policy.url.replace(a, b),
      catalogRevision: "qualified-cursor-replacement",
    };
    const dependencies = {
      download: async ({ destination }: { destination: string }) => {
        await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
        await NodeFSP.writeFile(destination, "archive");
      },
      verify: async () => {},
      materialize: async ({
        destination,
        executablePath,
      }: {
        destination: string;
        executablePath: string;
      }) => {
        const executable = NodePath.join(destination, executablePath);
        await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
        await NodeFSP.writeFile(executable, "native fixture", { mode: 0o755 });
        return executable;
      },
      smoke: async () => {},
    };
    const runtime = new ManagedCursorRuntime(root, dependencies);
    const signal = new AbortController().signal;
    await runtime.install({ artifact: policy, signal });
    await runtime.install({ artifact, signal });
    const reopened = new ManagedCursorRuntime(root, dependencies);
    const state = await reopened.status(artifact);
    expect(state.activeArtifact?.supersedes).toEqual([a]);
    expect(state.previousArtifact?.version).toBe(a);
    const broken = new ManagedCursorRuntime(root, {
      ...dependencies,
      smoke: async () => {
        throw new Error("native identity mismatch");
      },
    });
    await expect(
      broken.install({
        artifact: { ...artifact, version: `${a.split("-")[0]}-2222222`, supersedes: [a, b] },
        signal,
      }),
    ).rejects.toThrow("native identity mismatch");
    const afterFailure = await reopened.status(artifact);
    expect(afterFailure.activeArtifact).toEqual(state.activeArtifact);
    expect(afterFailure.previousArtifact).toEqual(state.previousArtifact);
  });
});
