// oxlint-disable effecttsgo/node-builtin-import -- A real folder for a small state file.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { forgetRan, newlyInstalled, noteRan } from "./ranVersions.ts";

it("calls a version new until it has run, and again after a removal", async () => {
  const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-ran-"));
  try {
    const session = { storagePath };
    expect(newlyInstalled(session, "a", "1.0")).toEqual({ reason: "install" });
    noteRan(session, "a", "1.0");
    noteRan(session, "b", "3.0");
    // A restart, or off and on again.
    expect(newlyInstalled(session, "a", "1.0")).toBeUndefined();
    expect(newlyInstalled(session, "a", "1.1")).toEqual({
      reason: "update",
      previousVersion: "1.0",
    });
    forgetRan(session, "a");
    expect(newlyInstalled(session, "a", "1.0")).toEqual({ reason: "install" });
    expect(newlyInstalled(session, "b", "3.0")).toBeUndefined();
  } finally {
    await NodeFSP.rm(storagePath, { recursive: true });
  }
});
