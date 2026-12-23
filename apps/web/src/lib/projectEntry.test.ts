import { describe, expect, it } from "@effect/vitest";
import { mSource } from "gt-react";
import { resolveDroppedProjectFolder } from "./projectEntry";

describe("project entry helpers", () => {
  it("accepts one Electron-resolved folder and rejects files", () => {
    const folder = {} as File;
    expect(
      resolveDroppedProjectFolder(
        {
          files: [folder],
          items: [
            {
              kind: "file",
              getAsFile: () => folder,
              webkitGetAsEntry: () => ({ isDirectory: true, isFile: false }),
            },
          ],
        },
        () => "/Users/me/Study",
        mSource,
      ),
    ).toEqual({ path: "/Users/me/Study" });

    expect(
      resolveDroppedProjectFolder(
        {
          files: [folder],
          items: [
            {
              kind: "file",
              getAsFile: () => folder,
              webkitGetAsEntry: () => ({ isDirectory: false, isFile: true }),
            },
          ],
        },
        () => "/Users/me/note.txt",
        mSource,
      ),
    ).toEqual({ error: "Drop a folder, not a file." });
  });
});
