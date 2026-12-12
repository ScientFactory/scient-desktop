import { describe, expect, it } from "vite-plus/test";

import { shouldHandleComposerAttachmentPaste } from "./composerAttachmentFiles";

describe("composer attachment paste", () => {
  it("claims previewable image files copied with their file name, not beside other text", () => {
    const image = new File(["tiff"], "photo.tiff", { type: "image/tiff" });
    expect(shouldHandleComposerAttachmentPaste({ files: [image], plainText: "photo.tiff" })).toBe(
      true,
    );
    // Rich text sources (Word, Pages) often add a TIFF picture of the copied text.
    expect(
      shouldHandleComposerAttachmentPaste({ files: [image], plainText: "Image caption" }),
    ).toBe(false);
  });
});
