import { ScientDocumentPdfExportError } from "@t3tools/contracts/scientDocumentExport";
import type { ScientConversationExportRequest } from "@t3tools/contracts/scientConversationExport";
import * as Effect from "effect/Effect";

import { ConversationExportService } from "../conversationExport/ConversationExportService.ts";
import { captureConversationBundle } from "./ConversationPdfCapture.ts";

export const prepareConversationPdf = Effect.fn("ConversationPdfPreparation.prepare")(function* (
  request: ScientConversationExportRequest,
) {
  if (request.format !== "pdf") {
    return yield* new ScientDocumentPdfExportError({
      reason: "invalid-source",
      detail: "Only a PDF export request can prepare a conversation PDF.",
    });
  }
  const exports = yield* ConversationExportService;
  const { bundle } = yield* exports.document(request).pipe(
    Effect.catchTags({
      ConversationSnapshotReadError: () =>
        Effect.fail(
          new ScientDocumentPdfExportError({
            reason: "failed",
            detail: "Scient could not read the conversation for export.",
          }),
        ),
      ConversationExportFileError: () =>
        Effect.fail(
          new ScientDocumentPdfExportError({
            reason: "storage",
            detail: "Scient could not prepare the conversation for export.",
          }),
        ),
    }),
  );
  return yield* captureConversationBundle(bundle);
});
