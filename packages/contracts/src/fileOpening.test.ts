import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { EnvironmentFilePath, EnvironmentFilePrepareResult } from "./fileOpening.ts";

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
});
