import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import {
  ConversationSnapshotV1,
  DocumentCitation,
  ScientConversationExportError,
  ScientConversationExportPreparation,
  ScientConversationExportResult,
} from "./scientConversationExport.ts";

const DIGEST = `sha256:${"a".repeat(64)}`;
const decodeSnapshot = Schema.decodeUnknownSync(ConversationSnapshotV1);
const decodeCitation = Schema.decodeUnknownSync(DocumentCitation);
const decodeUnknownResult = Schema.decodeUnknownSync(ScientConversationExportResult);
const decodeUnknownPreparation = Schema.decodeUnknownSync(ScientConversationExportPreparation);
const decodeUnknownError = Schema.decodeUnknownSync(ScientConversationExportError);

const snapshot = {
  format: "scient.conversation-snapshot",
  version: 1,
  thread: {
    title: "Export design",
    createdAt: "2026-09-27T14:00:00.000Z",
    updatedAt: "2026-09-27T15:00:00.000Z",
    provider: "codex",
    model: "gpt-5",
  },
  provenance: { _tag: "original" },
  captured: {
    threadId: "thread-1",
    snapshotSequence: 42,
    threadSequence: 40,
    capturedAt: "2026-09-27T15:00:01.000Z",
  },
  selection: { workLog: true, reasoning: false, throughMessageId: null },
  messages: [
    {
      n: 1,
      id: "message-1",
      role: "user",
      turnId: null,
      createdAt: "2026-09-27T14:05:00.000Z",
      updatedAt: "2026-09-27T14:05:00.000Z",
      text: "Please investigate [File quote](scient-ref:r1)",
      attachments: [
        {
          localId: "thread-1-5b8f1c2e",
          kind: "image",
          name: "figure.png",
          mimeType: "image/png",
          sizeBytes: 12,
          pastedText: false,
          available: true,
        },
      ],
      references: [
        {
          _tag: "file-excerpt",
          id: "r1",
          label: "File quote",
          path: "notes/report.md",
          startLine: 3,
          endLine: 4,
          unsaved: false,
          text: "quoted",
          comment: null,
        },
      ],
    },
  ],
  reasoning: [],
  workLog: [
    {
      _tag: "tool",
      id: "activity-1",
      turnId: "turn-1",
      createdAt: "2026-09-27T14:05:30.000Z",
      title: "Ran command",
      itemType: "command_execution",
      toolName: null,
      status: "completed",
      command: { text: "ls", omittedLines: 0, omittedChars: 0 },
      detail: null,
      output: { text: "a\n…\nz", omittedLines: 10, omittedChars: 40 },
      changedFiles: [],
      omittedChangedFiles: 0,
    },
  ],
  proposedPlans: [],
  questionAnswers: [],
  omittedRunningTurn: null,
  warnings: [{ _tag: "running-turn-omitted", turnId: "turn-2" }],
  contentDigest: DIGEST,
};

describe("conversation export contracts", () => {
  it("rejects an unknown snapshot version and a malformed digest", () => {
    expect(() => decodeSnapshot({ ...snapshot, version: 2 })).toThrow();
    expect(() => decodeSnapshot({ ...snapshot, contentDigest: "sha256:x" })).toThrow();
  });

  it("records import provenance with external identities only", () => {
    const decoded = decodeSnapshot({
      ...snapshot,
      provenance: {
        _tag: "import",
        source: "markdown",
        exportId: "7f3c9a2e41b8",
        sourceThreadId: null,
        packageDigest: DIGEST,
        sourceFormat: "scient-conversation-markdown",
        sourceFormatVersion: 1,
        importedAt: "2026-09-28T09:00:00.000Z",
      },
    });
    expect(decoded.provenance._tag).toBe("import");
    expect(() =>
      decodeSnapshot({
        ...snapshot,
        provenance: { _tag: "import", source: "email", exportId: "x" },
      }),
    ).toThrow();
  });

  it("types inline references and never carries an open context payload", () => {
    const withReference = (reference: unknown) => ({
      ...snapshot,
      messages: [{ ...snapshot.messages[0], references: [reference] }],
    });
    const decoded = decodeSnapshot(
      withReference({
        ...snapshot.messages[0]!.references[0],
        cwd: "/Users/someone/project",
        environmentId: "environment-1",
      }),
    );
    expect(decoded.messages[0]!.references[0]).not.toHaveProperty("cwd");
    expect(decoded.messages[0]!.references[0]).not.toHaveProperty("environmentId");
    expect(() =>
      decodeSnapshot(withReference({ _tag: "unknown-kind", id: "r1", label: "x", payload: {} })),
    ).toThrow();
    expect(
      decodeSnapshot({
        ...snapshot,
        messages: [{ ...snapshot.messages[0], context: { version: 1, records: [] } }],
      }).messages[0],
    ).not.toHaveProperty("context");
  });

  it("never accepts a provider payload on a work-log entry", () => {
    const decoded = decodeSnapshot({
      ...snapshot,
      workLog: [{ ...snapshot.workLog[0], data: { secret: "token" } }],
    });
    expect(decoded.workLog[0]).not.toHaveProperty("data");
  });

  it("lets an older client read a newer server's formats, warnings, and refusals", () => {
    const preparation = decodeUnknownPreparation({
      threadId: "thread-1",
      title: "Export design",
      formats: [
        { format: "markdown", available: true, unavailableReason: null },
        { format: "epub", available: true, unavailableReason: null },
      ],
      messageCount: 2,
      attachmentCount: 0,
      workLogEntryCount: 0,
      reasoningCount: 0,
      runningTurnOmitted: false,
      messages: [],
    });
    expect(preparation.formats.map((format) => format.format)).toEqual(["markdown"]);

    const result = decodeUnknownResult({
      exportId: "export-1",
      format: "markdown",
      contentDigest: DIGEST,
      messageCount: 2,
      file: null,
      text: "# Export design\n",
      warnings: [
        { code: "attachment-unavailable", message: "Attachment “a.png” was unavailable." },
        { code: "some-future-warning", message: "Something new happened." },
      ],
    });
    expect(result.warnings).toEqual([
      { code: "attachment-unavailable", message: "Attachment “a.png” was unavailable." },
      { code: null, message: "Something new happened." },
    ]);

    const refusal = decodeUnknownError({
      _tag: "ScientConversationExportError",
      reason: "some-future-reason",
      message: "This export is not possible yet.",
    });
    expect(refusal.reason).toBeNull();
    expect(refusal.message).toBe("This export is not possible yet.");
    expect(
      decodeUnknownError({
        _tag: "ScientConversationExportError",
        reason: "too-large",
        message: "Too large.",
      }).reason,
    ).toBe("too-large");
  });

  it("carries a book with an editor and a corporate author, and no unknown fields", () => {
    const citation = decodeCitation({
      _tag: "bibliographic",
      id: "c2",
      key: "who2023",
      reference: {
        id: "src-2",
        type: "book",
        title: "Global report",
        author: [{ literal: "World Health Organization" }],
        editor: [{ family: "Jones", given: "B." }],
        issued: { "date-parts": [[2023]] },
        accessed: { "date-parts": [[2026, 9, 1]] },
        publisher: "WHO Press",
        "publisher-place": "Geneva",
        edition: "2",
        ISBN: "978-92-4-000000-0",
        custom: { secret: "never carried" },
      },
    });
    if (citation._tag !== "bibliographic" || citation.reference === null)
      throw new Error("Expected a bibliographic reference.");
    expect(citation.reference.author).toEqual([{ literal: "World Health Organization" }]);
    expect(citation.reference.editor).toEqual([{ family: "Jones", given: "B." }]);
    expect(citation.reference).not.toHaveProperty("custom");
    expect(() =>
      decodeCitation({
        _tag: "bibliographic",
        id: "c3",
        key: "x",
        reference: { id: "x", type: "not-a-csl-type" },
      }),
    ).toThrow();
    expect(() =>
      decodeCitation({
        _tag: "bibliographic",
        id: "c3",
        key: "x",
        reference: { id: "x", type: "book", author: [{ suffix: "Jr." }] },
      }),
    ).toThrow();
  });
});
