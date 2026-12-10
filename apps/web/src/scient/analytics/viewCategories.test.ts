import { expect, it } from "vite-plus/test";
import type { RightPanelSurface } from "~/rightPanelStore";
import { panelCategory, panelViewProperties, settingsCategory } from "./viewCategories";

type RightPanelFileAttachment = NonNullable<
  Extract<RightPanelSurface, { kind: "file" }>["attachment"]
>;

it("categorizes nested settings without transmitting identifiers", () => {
  expect(settingsCategory("/settings/providers/PRIVATE")).toBe("providers");
  expect(settingsCategory("/settings/PRIVATE")).toBe("other");
  expect(settingsCategory("/PRIVATE")).toBeNull();
});
it("never uses panel identity, path or titles as categories", () => {
  expect(
    panelCategory({
      id: "file:PRIVATE",
      kind: "file",
      relativePath: "PRIVATE",
      revealLine: null,
      revealRequestId: 0,
    }),
  ).toBe("file-preview");
  expect(panelCategory({ id: "browser:PRIVATE", kind: "preview", resourceId: "PRIVATE" })).toBe(
    "browser",
  );
  expect(
    panelCategory({
      id: "scient:compute:PRIVATE",
      kind: "scient",
      module: "compute",
      cwd: "PRIVATE",
    }),
  ).toBe("compute");
});
it("reports a file tab's extension and nothing else about it", () => {
  const file = (relativePath: string, attachmentName?: string) =>
    panelViewProperties({
      id: "file:PRIVATE",
      kind: "file",
      relativePath,
      revealLine: null,
      revealRequestId: 0,
      ...(attachmentName === undefined
        ? {}
        : { attachment: { name: attachmentName } as RightPanelFileAttachment }),
    });
  expect(file("PRIVATE/Results.v2.CSV")).toEqual({ category: "file-preview", fileType: "csv" });
  expect(file("PRIVATE\\Makefile")).toEqual({ category: "file-preview", fileType: "none" });
  expect(file("PRIVATE/.env")).toEqual({ category: "file-preview", fileType: "none" });
  expect(file("PRIVATE-attachment-id", "scan.TIFF")).toEqual({
    category: "file-preview",
    fileType: "tiff",
  });
  expect(
    panelViewProperties({
      id: "scient:file:PRIVATE",
      kind: "scient",
      module: "file",
      path: "/Users/PRIVATE/brain.nii",
      line: null,
    }),
  ).toEqual({ category: "file-preview", fileType: "nii" });
  expect(panelViewProperties({ id: "scient:sources", kind: "scient", module: "sources" })).toEqual({
    category: "sources",
  });
});
