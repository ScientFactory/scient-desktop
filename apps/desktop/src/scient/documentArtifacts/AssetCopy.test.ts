// oxlint-disable effecttsgo/node-builtin-import -- Tests verify real atomic filesystem behavior in an isolated temp directory.
import { DesktopAssetCopyRequestSchema } from "@t3tools/contracts/ipc";
import { describe, it } from "@effect/vitest";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";

import { copyAssetToPath } from "./AssetCopy.ts";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("electron", () => ({ net: { fetch: fetchMock } }));

const request = DesktopAssetCopyRequestSchema.make({
  url: "https://assets.scient.test/report.pdf?token=fixture",
  suggestedFileName: "report.pdf",
});

describe("AssetCopy", () => {
  let temporaryDirectory = "";

  beforeEach(async () => {
    fetchMock.mockReset();
    temporaryDirectory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "scient-asset-copy-"),
    );
  });

  afterEach(async () => {
    await NodeFSP.rm(temporaryDirectory, { recursive: true, force: true });
  });

  it("streams exact bytes and atomically replaces an existing destination", async () => {
    const destinationPath = NodePath.join(temporaryDirectory, "report.pdf");
    await NodeFSP.writeFile(destinationPath, "old copy");
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0x25, 0x50, 0x44]));
            controller.enqueue(new Uint8Array([0x46, 0x2d, 0x31]));
            controller.close();
          },
        }),
        { status: 200 },
      ),
    );

    const result = await copyAssetToPath(request, destinationPath);

    expect(result).toEqual({ _tag: "saved", path: destinationPath });
    expect([...new Uint8Array(await NodeFSP.readFile(destinationPath))]).toEqual([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31,
    ]);
    expect(await NodeFSP.readdir(temporaryDirectory)).toEqual(["report.pdf"]);
  });

  it.each([
    [404, "source-unavailable"],
    [503, "network-failed"],
  ] as const)("maps HTTP %s without touching the destination", async (status, reason) => {
    const destinationPath = NodePath.join(temporaryDirectory, "report.pdf");
    fetchMock.mockResolvedValue(new Response(null, { status }));

    await expect(copyAssetToPath(request, destinationPath)).resolves.toEqual({
      _tag: "failed",
      reason,
    });
    await expect(NodeFSP.stat(destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes its temporary file when the response stream fails", async () => {
    const destinationPath = NodePath.join(temporaryDirectory, "report.pdf");
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
            controller.error(new Error("connection dropped"));
          },
        }),
        { status: 200 },
      ),
    );

    await expect(copyAssetToPath(request, destinationPath)).resolves.toEqual({
      _tag: "failed",
      reason: "network-failed",
    });
    expect(await NodeFSP.readdir(temporaryDirectory)).toEqual([]);
  });

  it("preserves the existing destination when publication fails", async () => {
    const destinationPath = NodePath.join(temporaryDirectory, "report.pdf");
    await NodeFSP.mkdir(destinationPath);
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46])));

    await expect(copyAssetToPath(request, destinationPath)).resolves.toEqual({
      _tag: "failed",
      reason: "write-failed",
    });
    expect((await NodeFSP.stat(destinationPath)).isDirectory()).toBe(true);
    expect(await NodeFSP.readdir(temporaryDirectory)).toEqual(["report.pdf"]);
  });

  it("reports transport failures and rejects non-HTTP sources", async () => {
    const destinationPath = NodePath.join(temporaryDirectory, "report.pdf");
    fetchMock.mockRejectedValue(new Error("offline"));

    await expect(copyAssetToPath(request, destinationPath)).resolves.toEqual({
      _tag: "failed",
      reason: "network-failed",
    });
    await expect(
      copyAssetToPath({ ...request, url: "file:///tmp/report.pdf" }, destinationPath),
    ).resolves.toEqual({ _tag: "failed", reason: "source-unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
