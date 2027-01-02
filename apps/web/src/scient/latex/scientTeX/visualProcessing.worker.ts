import { compileScientTeX } from "../latexVisualDocument";
import { estimateProjectionBytes } from "../visualProjectionCache";
import { bibliographyChoices, documentReferenceChoices } from "../latexAuthoringModel";
import type { VisualProcessingRequest, VisualProcessingReply } from "./visualProcessingProtocol";

self.addEventListener("message", (event: MessageEvent<VisualProcessingRequest>) => {
  const { id, input } = event.data;
  const reply: VisualProcessingReply = { id, output: null };
  try {
    if (input.kind === "project") {
      const projection = compileScientTeX(input.source, 0, input.setupSource);
      reply.output = {
        kind: "project",
        projection,
        projectionBytes: estimateProjectionBytes(projection),
      };
    } else if (input.kind === "references") {
      reply.output = { kind: "references", choices: documentReferenceChoices(input.source) };
    } else if (input.kind === "bibliography") {
      reply.output = {
        kind: "bibliography",
        choices: bibliographyChoices(input.source, input.path),
      };
    }
  } catch {
    // Worker failure falls back safely on the caller.
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated worker replies to its owner.
  self.postMessage(reply);
});
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated worker readiness signal.
self.postMessage({ ready: true });
