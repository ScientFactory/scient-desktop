import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { bibliographyChoices, documentReferenceChoices } from "./latexAuthoringModel";
import {
  visualChangeReply,
  type VisualProcessingRequest,
  type VisualProcessingReply,
} from "./visualProcessingProtocol";
import { createVisualProcessingState } from "./visualProcessingState";

const state = createVisualProcessingState();

self.addEventListener("message", (event: MessageEvent<VisualProcessingRequest>) => {
  const { id } = event.data;
  const input =
    event.data.input.kind === "change-delta" ? state.expand(event.data.input) : event.data.input;
  if (!input) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- This dedicated worker replies to its owner; its API has no target origin.
    self.postMessage({ id, output: null, needsFull: true } satisfies VisualProcessingReply);
    return;
  }
  const reply: VisualProcessingReply = { id, output: null };
  try {
    if (input.kind === "project") {
      const projection = projectLatexVisualDocument(input.source, 0, input.setupSource);
      const projectionBytes = state.sizeOf(projection);
      reply.output = { kind: "project", projection, projectionBytes };
      reply.retained = state.retain(id, projection, projectionBytes);
    } else if (input.kind === "references")
      reply.output = { kind: "references", choices: documentReferenceChoices(input.source) };
    else if (input.kind === "bibliography")
      reply.output = {
        kind: "bibliography",
        choices: bibliographyChoices(input.source, input.path),
      };
    else {
      const notices: string[] = [];
      const matchedBase = !!input.localBase && input.localBase === input.snapshotId;
      const change = applyLatexVisualDocumentChange(input.source, input.projection, input.content, {
        localRoot: matchedBase,
        stableLocalBase: matchedBase && !input.liveDefinitions,
        liveDefinitions: input.liveDefinitions === true,
        rootSource: input.rootSource,
        setupSource: input.setupSource,
        allowRootUpdates: input.allowRootUpdates,
        origins: input.origins ?? null,
        onMissingRequirement: (notice) => notices.push(notice),
      });
      reply.output = visualChangeReply(input, change, notices);
      if (change) reply.retained = state.retain(id, change.projection);
    }
  } catch {
    // Model failure leaves the draft with the renderer. Cache failure alone
    // still delivers the result, with no base for subsequent deltas.
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- This dedicated worker replies to its owner; its API has no target origin.
  self.postMessage(reply);
});
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- This dedicated worker replies to its owner; its API has no target origin.
self.postMessage({ ready: true });
