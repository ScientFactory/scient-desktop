import {
  AssetPreviewTypeValidationError,
  AssetWorkspaceAssetInspectionError,
  AssetWorkspaceAssetNotFoundError,
  AssetWorkspaceRootNormalizationError,
  type AssetResource,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as PlatformError from "effect/PlatformError";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { assetUrlFailureReason, videoElementFailureReason } from "./mediaUnavailableReason";

const resource: AssetResource = {
  _tag: "media-file",
  threadId: ThreadId.make("thread"),
  path: "E:\\Medical Simulator\\artifacts\\clip.mp4",
};

// The error as the client holds it: encoded by the server and decoded from JSON, as the RPC does.
const exitCodec = Schema.toCodecJson(
  Rpc.exitSchema(WsRpcGroup.requests.get(WS_METHODS.assetsCreateUrl)!),
);
function overTheWire(error: unknown): unknown {
  const wire = JSON.parse(
    JSON.stringify(Schema.encodeUnknownSync(exitCodec)(Exit.fail(error as never))),
  );
  const exit = Schema.decodeUnknownSync(exitCodec)(wire) as Exit.Exit<unknown, unknown>;
  if (!Exit.isFailure(exit)) throw new Error("expected a failure");
  return Cause.squash(exit.cause);
}

// What Node's fs reports and Effect's FileSystem wraps it in.
function nodeError(code: string, syscall: string) {
  return Object.assign(new Error(`${code}: failed, ${syscall} 'E:\\Medical Simulator\\clip.mp4'`), {
    code,
    syscall,
  });
}
function platformError(tag: PlatformError.SystemErrorTag, code: string) {
  return PlatformError.systemError({
    _tag: tag,
    module: "FileSystem",
    method: "stat",
    pathOrDescriptor: "E:\\Medical Simulator\\clip.mp4",
    cause: nodeError(code, "stat"),
  });
}
// The server's MediaFileOpenError, which the contracts do not export.
function mediaFileOpenError(code: string) {
  const error = new Error("Failed to open media file 'E:\\Medical Simulator\\clip.mp4'.", {
    cause: nodeError(code, "open"),
  });
  error.name = "MediaFileOpenError";
  return error;
}

describe("assetUrlFailureReason", () => {
  it.each([
    ["a missing file", new AssetWorkspaceAssetNotFoundError({ resource }), "not-found"],
    [
      "a file locked by another program (stat)",
      new AssetWorkspaceAssetInspectionError({ resource, cause: platformError("Busy", "EBUSY") }),
      "in-use",
    ],
    [
      "a file locked by another program (open)",
      new AssetWorkspaceAssetInspectionError({ resource, cause: mediaFileOpenError("EBUSY") }),
      "in-use",
    ],
    [
      "a file the server may not read (POSIX)",
      new AssetWorkspaceAssetInspectionError({
        resource,
        cause: platformError("PermissionDenied", "EACCES"),
      }),
      "no-permission",
    ],
    [
      "a file Windows denies access to",
      new AssetWorkspaceAssetInspectionError({ resource, cause: mediaFileOpenError("EPERM") }),
      "no-permission",
    ],
    [
      "a missing project folder",
      new AssetWorkspaceRootNormalizationError({
        resource,
        cause: Object.assign(new Error("Workspace root does not exist: E:\\Medical Simulator"), {
          name: "WorkspaceRootNotExistsError",
        }),
      }),
      "not-found",
    ],
    [
      "a type the server does not sign",
      new AssetPreviewTypeValidationError({ resource }),
      "unreadable",
    ],
    [
      "an unexplained inspection failure",
      new AssetWorkspaceAssetInspectionError({ resource, cause: new Error("boom") }),
      "unreadable",
    ],
  ])("names %s", (_name, error, reason) => {
    expect(assetUrlFailureReason({ error: overTheWire(error) })).toBe(reason);
  });

  it("names a connection without file access, and an unknown failure", () => {
    expect(assetUrlFailureReason({ reason: "missing-file-access" })).toBe("no-file-access");
    expect(assetUrlFailureReason({})).toBe("unreadable");
    expect(assetUrlFailureReason({ error: "offline" })).toBe("unreadable");
  });
});

describe("videoElementFailureReason", () => {
  const src = "http://environment.test/assets/clip.mp4";
  const respond = (status: number) => vi.fn(async () => new Response("x", { status }));

  it("reads the decode error without a request", async () => {
    const fetchImpl = respond(200);
    await expect(videoElementFailureReason({ code: 3 }, src, fetchImpl)).resolves.toBe(
      "unsupported-format",
    );
    await expect(videoElementFailureReason({ code: 1 }, src, fetchImpl)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("tells an unplayable format from a file the server cannot serve", async () => {
    await expect(videoElementFailureReason({ code: 4 }, src, respond(206))).resolves.toBe(
      "unsupported-format",
    );
    // The asset route answers 404 for expired links and unopenable files too.
    await expect(videoElementFailureReason({ code: 4 }, src, respond(404))).resolves.toBe(
      "unreadable",
    );
    await expect(videoElementFailureReason({ code: 4 }, src, respond(500))).resolves.toBe(
      "unreadable",
    );
    const refused = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(videoElementFailureReason({ code: 4 }, src, refused)).resolves.toBeNull();
  });
});
