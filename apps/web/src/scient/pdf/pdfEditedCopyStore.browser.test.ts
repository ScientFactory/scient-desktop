import type { PdfSourceDescriptor } from "@scientfactory/document-artifacts";
import { expect, it } from "vite-plus/test";

import { pdfEditedCopyKey, readPdfEditedCopy, rememberPdfEditedCopy } from "./pdfEditedCopyStore";

function generated(revisionId: string) {
  return {
    _tag: "generated-pdf",
    authority: "environment-1",
    logicalDocumentKey: "latex:main",
    title: "Paper",
    fileName: "Paper.pdf",
    capabilities: { canSaveCopy: true, canRevealSource: false },
    artifactId: `artifact-${revisionId}`,
    revisionId,
    bindingGeneration: 1,
    bindingStatus: "current",
    staleReason: null,
  } as PdfSourceDescriptor;
}

/** Starts from, and leaves behind, empty storage. */
function emptyStorage() {
  localStorage.clear();
  return { [Symbol.dispose]: () => localStorage.clear() };
}

const remember = (key: string) =>
  rememberPdfEditedCopy(key, {
    source: generated("edited"),
    sessionKey: key,
    showOriginal: false,
  });

it("remembers a generated PDF's copy per revision, so a rebuild shows the new build", () => {
  using _storage = emptyStorage();
  const before = pdfEditedCopyKey("document", generated("revision-1"));
  const after = pdfEditedCopyKey("document", generated("revision-2"));
  expect(before).not.toBe(after);
  remember(before);
  expect(readPdfEditedCopy(after)).toBeNull();
  // A save still finishing for the old build cannot replace the new build's copy.
  remember(after);
  remember(before);
  expect(readPdfEditedCopy(after)?.sessionKey).toBe(after);
});
