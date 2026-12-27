import { describe, expect, it } from "vite-plus/test";

import { applyUserDocumentSource, beginDocumentSave, createDocumentSession } from "./session.ts";

describe("Document session", () => {
  it("restores a local draft without mislabeling it as the disk baseline", () => {
    const session = createDocumentSession({
      source: "Disk",
      revision: "r1",
      draftSource: "Local draft",
    });

    expect(session).toMatchObject({
      baselineSource: "Disk",
      baselineRevision: "r1",
      draftSource: "Local draft",
      editVersion: 1,
      confirmedEditVersion: 0,
    });
    expect(beginDocumentSave(session)).toMatchObject({
      source: "Local draft",
      expectedRevision: "r1",
      editVersion: 1,
    });
  });

  it("creates save intent only for an actual source change", () => {
    const initial = createDocumentSession({ source: "before\n", revision: "r1" });
    expect(applyUserDocumentSource(initial, "before\n")).toBe(initial);

    const changed = applyUserDocumentSource(initial, "after\n");
    expect(beginDocumentSave(changed)).toMatchObject({
      source: "after\n",
      expectedRevision: "r1",
      editVersion: 1,
    });
  });
});
