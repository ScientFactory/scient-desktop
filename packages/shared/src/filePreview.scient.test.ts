import { describe, expect, it } from "vite-plus/test";
import {
  filePreviewKind,
  hostPreviewMimeTypeFromExtension,
  isWorkspaceBrowserPreviewPath,
  isWorkspacePdfPreviewPath,
  isWorkspacePreviewEntryPath,
  decodeFilePreviewText,
  officePreviewKind,
} from "./filePreview.ts";

describe("workspace file previews", () => {
  // regression: 7a52cad490 test(files): distinguish PDF paths from authored URLs
  it.each(["paper.pdf", "reports#archive/document.pdf", "report.pdf?copy.pdf"])(
    "recognizes literal PDF preview path %s",
    (path) => {
      expect(isWorkspacePdfPreviewPath(path)).toBe(true);
      expect(isWorkspaceBrowserPreviewPath(path)).toBe(true);
    },
  );

  // regression: 7a52cad490 test(files): distinguish PDF paths from authored URLs
  it.each(["paper.pdf.txt", "paper.pdf#notes.txt", "paper%2Epdf"])(
    "rejects literal non-PDF path %s",
    (path) => {
      expect(isWorkspacePdfPreviewPath(path)).toBe(false);
    },
  );

  // regression: #10311 previews classify by the literal filename, not URL-like suffixes
  it.each(["image.png.ts", "image.png#notes.txt", "image%2Epng"])(
    "rejects non-preview path %s",
    (path) => {
      expect(isWorkspacePreviewEntryPath(path)).toBe(false);
    },
  );

  // Shows, macro-enabled decks and templates share the .pptx package and open in its viewer.
  it.each([
    ["פרק 4א חדש.ppsm", "application/vnd.ms-powerpoint.slideshow.macroEnabled.12"],
    ["deck.PPSX", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    ["deck.pptm", "application/vnd.ms-powerpoint.presentation.macroEnabled.12"],
    ["deck.potx", "application/vnd.openxmlformats-officedocument.presentationml.template"],
    ["deck.potm", "application/vnd.ms-powerpoint.template.macroEnabled.12"],
  ])("previews PowerPoint variant %s as a presentation", (name, mimeType) => {
    expect(officePreviewKind({ name })).toBe("pptx");
    expect(filePreviewKind({ name, mimeType })).toBe("pptx");
    expect(filePreviewKind({ name, mimeType: "" })).toBe("pptx");
    expect(filePreviewKind({ name, mimeType: "application/octet-stream" })).toBe("pptx");
    expect(filePreviewKind({ name: "download", mimeType })).toBe("pptx");
    expect(isWorkspacePreviewEntryPath(`slides/${name}`)).toBe(true);
    const extension = name.slice(name.lastIndexOf("."));
    expect(hostPreviewMimeTypeFromExtension(extension)?.toLowerCase()).toBe(mimeType.toLowerCase());
  });

  // Legacy binary decks need a converter the preview does not have. Like any unfamiliar type they
  // are offered to the text viewer, whose byte check rejects the OLE container as binary.
  it.each(["deck.ppt", "deck.pps"])("leaves legacy deck %s unsupported", (name) => {
    expect(officePreviewKind({ name })).toBeNull();
    expect(filePreviewKind({ name, mimeType: "" })).toBe("text");
    const oleHeader = new Uint8Array(512);
    oleHeader.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0x3e, 0, 3, 0]);
    expect(() => decodeFilePreviewText(oleHeader)).toThrow(
      expect.objectContaining({ code: "text-binary" }),
    );
    expect(isWorkspacePreviewEntryPath(name)).toBe(false);
  });
});
