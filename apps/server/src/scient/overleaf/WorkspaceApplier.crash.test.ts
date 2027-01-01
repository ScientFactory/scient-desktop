// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
// Linux and macOS; WorkspaceApplier.crash.platform.test.ts holds the cases Windows runs too.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { privateFoldersAndIdentityHost } from "../workspace/fileExchange.testkit.ts";
import { crashAt, editorReads, put, read } from "./WorkspaceApplier.crash.testkit.ts";
import { fixture } from "./WorkspaceApplier.testkit.ts";

const hasPrivateFoldersAndIdentity = await privateFoldersAndIdentityHost();

describe.skipIf(!hasPrivateFoldersAndIdentity)("WorkspaceApplier after real process death", () => {
  // A peer is checked by what stands there, not only by its bytes.
  it.live("publishes nothing when a peer that should be absent becomes a link", () =>
    fixture(async (h) => {
      await crashAt(h, "prepared", {
        captured: { "guard.tex": "guard" },
        target: { "a.tex": "remote", "b.tex": "B", "guard.tex": "guard" },
      });
      await NodeFSP.writeFile(NodePath.join(h.root, "outside"), "B");
      await NodeFSP.symlink(NodePath.join(h.root, "outside"), NodePath.join(h.cwd, "b.tex"));
      await h.restart();
      await editorReads(h);
      expect(await read(h.cwd, "a.tex")).toBeNull();
      await h.apply("crash").catch(() => undefined);
      expect(await read(h.cwd, "a.tex")).toBeNull();
    }),
  );

  it.live("removes nothing from a folder the group empties when another file appears in it", () =>
    fixture(async (h) => {
      const old = "notes/deep/old.tex";
      await crashAt(h, "prepared", {
        captured: { [old]: "old", "a.tex": "base" },
        target: { notes: "remote", "a.tex": "remote" },
      });
      await put(h.cwd, { "notes/foreign.tex": "foreign" });
      await h.restart();
      await editorReads(h);
      expect(await read(h.cwd, old)).toBe("old");
      expect(await read(h.cwd, "notes/foreign.tex")).toBe("foreign");
    }),
  );

  it.live("publishes nothing when a peer's folder is replaced by a link to the same bytes", () =>
    fixture(async (h) => {
      await crashAt(h, "prepared", {
        captured: { "a.tex": "base", "sub/guard.tex": "guard" },
        target: { "a.tex": "remote", "sub/guard.tex": "guard" },
      });
      await NodeFSP.rename(NodePath.join(h.cwd, "sub"), NodePath.join(h.cwd, "sub-original"));
      await put(NodePath.join(h.root, "outside"), { "guard.tex": "guard" });
      await NodeFSP.symlink(NodePath.join(h.root, "outside"), NodePath.join(h.cwd, "sub"));
      await h.restart();
      await editorReads(h);
      expect(await read(h.cwd, "a.tex")).toBe("base");
    }),
  );
});
