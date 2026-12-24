import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  ConversationImportNotice,
  importFailureMessage,
  importFileProblem,
} from "./importDialog.logic";
import { ScientConversationImportError } from "@t3tools/contracts/scientConversationImport";

describe("importFileProblem", () => {
  it("refuses other formats, empty files, and files over the limit", () => {
    expect(importFileProblem("notes.scic", 10, mSource)).toBeNull();
    expect(importFileProblem("Notes.MD", 10, mSource)).toBeNull();
    expect(importFileProblem("notes.txt", 10, mSource)).toContain("(.scic)");
    expect(importFileProblem("notes.scic", 0, mSource)).toBe("This file is empty.");
    expect(importFileProblem("notes.md", 17 * 1024 * 1024, mSource)).toBe(
      "This file is larger than Scient can import.",
    );
  });
});

describe("importFailureMessage", () => {
  const rejected = (message: string, entry: string | null = null) =>
    new ScientConversationImportError({
      reason: "package-rejected",
      rejection: { reason: "unsafe-path", entry },
      message,
    });

  it("never shows reason codes or entry paths", () => {
    const expected = "This file can't be imported. It didn't pass Scient's checks.";
    expect(importFailureMessage(rejected("Rejected: unsafe-path"), "fallback")).toBe(expected);
    expect(
      importFailureMessage(
        rejected("Entry attachments/../../etc is unsafe.", "attachments/../../etc"),
        "fallback",
      ),
    ).toBe(expected);
    expect(importFailureMessage(rejected("Bad entry at C:\\temp\\x"), "fallback")).toBe(expected);
  });

  it("keeps connection and internal errors out of the dialog", () => {
    expect(
      importFailureMessage(
        new Error(
          "Failed to fetch remote environment endpoint http://127.0.0.1:1234/api (TypeError)",
        ),
        "This file couldn't be checked. Try again.",
      ),
    ).toBe("This file couldn't be checked. Try again.");
    expect(
      importFailureMessage(new ConversationImportNotice({ message: "Plain words." }), "fallback"),
    ).toBe("Plain words.");
  });
});
