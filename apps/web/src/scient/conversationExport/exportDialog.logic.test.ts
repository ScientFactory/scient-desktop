import { MessageId, ThreadId, type ScientConversationExportPreparation } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  RUNNING_TURN_WARNING,
  buildExportRequest,
  copyMarkdownRequest,
  exportDialogWarnings,
  exportFormatAvailability,
  initialExportDialogState,
  offeredVariant,
} from "./exportDialog.logic";
import {
  registeredConversationExportFormats,
  type ConversationExportFormatRegistration,
} from "./formatRegistry";
import "./formats";

const preparation: ScientConversationExportPreparation = {
  threadId: ThreadId.make("thread-1"),
  title: "Study",
  formats: [{ format: "markdown", available: true, unavailableReason: null }],
  messageCount: 2,
  attachmentCount: 0,
  workLogEntryCount: 3,
  reasoningCount: 1,
  runningTurnOmitted: false,
  messages: [
    {
      messageId: MessageId.make("m1"),
      n: 1,
      role: "user",
      createdAt: "2026-09-27T10:00:00.000Z",
      excerpt: "Hi",
    },
    {
      messageId: MessageId.make("m2"),
      n: 2,
      role: "assistant",
      createdAt: "2026-09-27T10:01:00.000Z",
      excerpt: "Hello",
    },
  ],
};
const registrations = registeredConversationExportFormats();

describe("export dialog", () => {
  it("marks a format the server does not advertise as unavailable with its reason", () => {
    expect(exportFormatAvailability("markdown", preparation, registrations, mSource)).toEqual({
      available: true,
    });
    expect(exportFormatAvailability("scic", preparation, registrations, mSource)).toEqual({
      available: false,
      reason: "Not available on this Scient.",
    });
    expect(
      exportFormatAvailability(
        "pdf",
        {
          ...preparation,
          formats: [
            {
              format: "pdf",
              available: false,
              unavailableReason: "A connected Scient desktop is required.",
            },
          ],
        },
        registrations,
        mSource,
      ),
    ).toEqual({ available: false, reason: "A connected Scient desktop is required." });
  });

  it("adds a format's client requirement to the server's capability", () => {
    const withPdf = {
      ...preparation,
      formats: [{ format: "pdf" as const, available: true, unavailableReason: null }],
    };
    const pdf: ConversationExportFormatRegistration = {
      format: "pdf",
      label: "PDF",
      menuLabel: "PDF (.pdf)",
      about: "About.",
      saveLabel: "Save PDF",
      clientAvailability: () => ({ available: false, reason: "Needs the desktop app." }),
    };
    expect(exportFormatAvailability("pdf", withPdf, [pdf], mSource)).toEqual({
      available: false,
      reason: "Needs the desktop app.",
    });
    expect(
      exportFormatAvailability(
        "pdf",
        withPdf,
        [{ ...pdf, clientAvailability: () => ({ available: true }) }],
        mSource,
      ),
    ).toEqual({ available: true });
  });

  it("offers text or zip only when the conversation has attachments", () => {
    const state = initialExportDialogState(registrations, "markdown");
    expect(offeredVariant(state, preparation, registrations)).toBeNull();
    const withAttachments = { ...preparation, attachmentCount: 2 };
    expect(
      offeredVariant(state, withAttachments, registrations)?.choices.map((choice) => choice.label),
    ).toEqual(["Text only (.md)", "With attachments (.zip)"]);
  });

  it("reports a running turn without changing the include choices", () => {
    expect(exportDialogWarnings(preparation, mSource)).toEqual([]);
    expect(exportDialogWarnings({ ...preparation, runningTurnOmitted: true }, mSource)).toEqual([
      RUNNING_TURN_WARNING,
    ]);
  });

  it("builds the request from the choices", () => {
    const state = {
      ...initialExportDialogState(registrations, "markdown"),
      includeWorkLog: true,
      variant: "with-attachments",
    };
    expect(
      buildExportRequest({
        threadId: preparation.threadId,
        state,
        preparation: { ...preparation, attachmentCount: 1 },
        registrations,
        timeZone: "Asia/Jerusalem",
      }),
    ).toEqual({
      threadId: "thread-1",
      format: "markdown",
      delivery: "file",
      timeZone: "Asia/Jerusalem",
      options: {
        includeWorkLog: true,
        includeReasoning: false,
        range: { _tag: "whole" },
        markdownPackaging: "with-attachments",
      },
    });
    expect(
      buildExportRequest({
        threadId: ThreadId.make("t1"),
        state: initialExportDialogState(registrations, "scic"),
        preparation,
        registrations,
        timeZone: null,
      }),
    ).toEqual({
      threadId: "t1",
      format: "scic",
      options: { includeWorkLog: false, includeReasoning: false, range: { _tag: "whole" } },
      delivery: "file",
    });
  });

  it("copies the whole conversation as text-only Markdown without work log or reasoning", () => {
    expect(copyMarkdownRequest(ThreadId.make("t1"), "Europe/Paris")).toEqual({
      threadId: "t1",
      format: "markdown",
      delivery: "clipboard",
      timeZone: "Europe/Paris",
      options: {
        includeWorkLog: false,
        includeReasoning: false,
        range: { _tag: "whole" },
        markdownPackaging: "text",
      },
    });
  });
});
