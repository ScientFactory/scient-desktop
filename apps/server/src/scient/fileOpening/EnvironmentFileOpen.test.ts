// oxlint-disable effecttsgo/node-builtin-import -- FileSystem cannot create a FIFO.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentFilePath } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { classifyEnvironmentFile, prepareEnvironmentFileOpen } from "./EnvironmentFileOpen.ts";

const TestLayer = NodeServices.layer;
const bytes = (value: string) => new TextEncoder().encode(value);

describe("EnvironmentFileOpen", () => {
  it.each([
    ["paper.data", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]), "pdf"],
    ["figure.bin", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image"],
    ["report.html", bytes("<html><body><button>Run</button></body></html>"), "html"],
    ["README.md", bytes("# Results\n\n$E = mc^2$"), "markdown"],
    ["component.tsx", bytes("export const Figure = () => <svg />;"), "text"],
    ["archive.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]), "binary"],
  ] as const)("classifies %s as %s", (filePath, sample, expectedKind) => {
    expect(classifyEnvironmentFile({ filePath, bytes: sample }).kind).toBe(expectedKind);
  });

  it("detects UTF-16 text without treating its NUL bytes as binary", () => {
    const sample = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00]);
    expect(classifyEnvironmentFile({ filePath: "notes.txt", bytes: sample })).toMatchObject({
      kind: "text",
      textEncoding: "utf-16le",
    });
  });

  it("does not misclassify a bounded UTF-8 sample that ends inside a character", () => {
    const partialEuro = new Uint8Array([0x41, 0xe2, 0x82]);
    expect(
      classifyEnvironmentFile({
        filePath: "large-report.txt",
        bytes: partialEuro,
        sampleTruncated: true,
      }).kind,
    ).toBe("text");
    expect(
      classifyEnvironmentFile({ filePath: "corrupt-report.txt", bytes: partialEuro }).kind,
    ).toBe("binary");
  });

  it.effect("canonicalizes, inspects, and samples a real file through a scoped handle", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-file-open-" });
      const realFile = path.join(root, "reports", "result.tsx");
      const linkedFile = path.join(root, "linked-result.tsx");
      const contents = "export function Result() { return <div>42</div>; }\n";
      yield* fileSystem.makeDirectory(path.dirname(realFile), { recursive: true });
      yield* fileSystem.writeFileString(realFile, contents);
      yield* fileSystem.symlink(realFile, linkedFile);

      const prepared = yield* prepareEnvironmentFileOpen({
        path: EnvironmentFilePath.make(linkedFile),
      });

      expect(prepared.canonicalPath).toBe(yield* fileSystem.realPath(realFile));
      expect(prepared.fileName).toBe("result.tsx");
      expect(prepared.byteLength).toBe(bytes(contents).byteLength);
      expect(prepared.mtimeMs).toEqual(expect.any(Number));
      expect(prepared.presentation).toMatchObject({ kind: "text" });
    }).pipe(Effect.provide(TestLayer), Effect.scoped),
  );

  it.effect("reports stable failure categories for relative, missing, and directory paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-file-errors-" });

      const relative = yield* Effect.flip(
        prepareEnvironmentFileOpen({ path: EnvironmentFilePath.make("notes.txt") }),
      );
      expect(relative.failure).toBe("path_not_absolute");

      const missing = yield* Effect.flip(
        prepareEnvironmentFileOpen({
          path: EnvironmentFilePath.make(path.join(root, "missing.txt")),
        }),
      );
      expect(missing.failure).toBe("not_found");

      const directory = yield* Effect.flip(
        prepareEnvironmentFileOpen({ path: EnvironmentFilePath.make(root) }),
      );
      expect(directory.failure).toBe("not_a_file");
    }).pipe(Effect.provide(TestLayer), Effect.scoped),
  );

  // Needs mkfifo; Windows has no FIFOs. Opening one for reading would block
  // until a writer appears, so the type must be checked before opening.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "rejects a FIFO as not a file without blocking on open",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-file-fifo-" });
        const fifoPath = path.join(root, "pipe");
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve, reject) =>
              NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
                error ? reject(error) : resolve(),
              ),
            ),
        );

        const error = yield* Effect.flip(
          prepareEnvironmentFileOpen({ path: EnvironmentFilePath.make(fifoPath) }),
        ).pipe(Effect.timeout("5 seconds"));

        expect(error.failure).toBe("not_a_file");
      }).pipe(Effect.provide(TestLayer), Effect.scoped),
  );
});
