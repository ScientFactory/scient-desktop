import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  EnvironmentFileChangeEvent,
  EnvironmentFilePath,
  EnvironmentFilePrepareResult,
} from "./fileOpening.ts";

const decodeEnvironmentFileChangeEvent = Schema.decodeUnknownSync(EnvironmentFileChangeEvent);
const decodeEnvironmentFilePrepareResult = Schema.decodeUnknownSync(EnvironmentFilePrepareResult);

describe("environment file opening contracts", () => {
  it("rejects NUL paths and invalid metadata", () => {
    expect(() => EnvironmentFilePath.make("/tmp/bad\0file")).toThrow();
    expect(() =>
      decodeEnvironmentFilePrepareResult({
        canonicalPath: "/tmp/file.txt",
        fileName: "file.txt",
        byteLength: -1,
        mtimeMs: null,
        presentation: { kind: "text", mediaType: "" },
      }),
    ).toThrow();
  });

  it("keeps exact-file invalidation hints path-scoped", () => {
    expect(
      decodeEnvironmentFileChangeEvent({
        _tag: "file-changed",
        path: "/Users/researcher/results/figure.svg",
      }),
    ).toEqual({
      _tag: "file-changed",
      path: "/Users/researcher/results/figure.svg",
    });
    expect(() =>
      decodeEnvironmentFileChangeEvent({ _tag: "file-changed", path: "bad\0path" }),
    ).toThrow();
  });
});
