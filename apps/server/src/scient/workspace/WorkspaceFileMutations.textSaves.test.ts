// oxlint-disable effecttsgo/node-builtin-import -- Real helper on real folders.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { WorkspaceBinaryFileError } from "../../workspace/WorkspaceFileSystem.ts";
import { bytesRevision } from "./RetainedFileMutation.ts";
import { fileMutationFixture, nativePublicationHost } from "./fileExchange.testkit.ts";

const native = await nativePublicationHost();

describe.skipIf(!native)("text saves through native publication", () => {
  it.live("refuses a text save over a file it cannot check whole as UTF-8 text", () =>
    fileMutationFixture(async (h) => {
      const large = new Uint8Array(1_048_577).fill(0x61);
      const utf16 = Uint8Array.from([0x6e, 0x00, 0x6f, 0x00, 0x74, 0x00, 0x65, 0x00]); // "note"
      for (const [name, bytes] of [
        ["latin1.md", Uint8Array.of(0x43, 0x61, 0x66, 0xe9)],
        ["large.md", large],
        ["notes", utf16],
      ] as const) {
        const file = NodePath.join(h.cwd, name);
        await NodeFSP.writeFile(file, bytes);
        const saved = await h.run(
          h.methods
            .writeFile({
              cwd: h.cwd,
              relativePath: name,
              expectedRevision: bytesRevision(bytes),
              contents: "# Plan\n",
            })
            .pipe(Effect.flip),
        );
        expect(saved, name).toBeInstanceOf(WorkspaceBinaryFileError);
        expect((await NodeFSP.readFile(file)).equals(bytes), name).toBe(true);
      }
    }),
  );
});
