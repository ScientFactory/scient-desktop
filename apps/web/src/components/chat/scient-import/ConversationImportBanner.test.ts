import type { OrchestrationConversationImport } from "@t3tools/contracts/scientConversationOrigin";
import { describe, expect, it, vi } from "vite-plus/test";

import { conversationImportNotice } from "./ConversationImportBanner";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const imported: OrchestrationConversationImport = {
  source: "scic",
  exportId: "export-1",
  sourceThreadId: "source-thread",
  packageDigest: `sha256:${"a".repeat(64)}`,
  sourceFormat: "scient-conversation",
  sourceFormatVersion: 1,
  importedAt: "2026-09-28T09:00:00.000Z",
  omissions: [{ _tag: "range-truncated", throughMessageN: 3 }],
};

describe("conversation import provenance notice", () => {
  it("lists the file's own notices after the omissions, each once", () => {
    const description = conversationImportNotice({
      ...imported,
      source: "markdown",
      notices: [
        "Attachment names are kept in the imported text; their file contents are not included.",
        "A newer version of Scient made this file. Anything this version does not recognise was skipped.",
        "Attachment names are kept in the imported text; their file contents are not included.",
      ],
    }).description;
    expect(description).toContain(
      "Not included: messages after message 3. Attachment names are kept in the imported text; their file contents are not included. A newer version of Scient made this file.",
    );
    expect(description.split("their file contents are not included").length).toBe(2);
    expect(conversationImportNotice(imported).description).not.toContain("file contents");
  });
});
