import {
  projectComputeOutputs,
  type ComputeOutput,
  type ComputeProjectedOutput,
  type ComputeRepresentation,
} from "@scientfactory/compute";

import {
  RASTER_IMAGE_TYPES,
  agentOutputText,
  isJsonMediaType,
  parseJsonLossless,
  type AgentOutputRecord,
  type AgentRepresentation,
} from "./agentOutputText.ts";

/** What the agent reads back from a run: one text transcript plus the figures to attach. */
export interface ComputeTranscript {
  readonly text: string;
  /** Every figure the run produced, attached or not. */
  readonly figures: ReadonlyArray<ComputeTranscriptFigure>;
}

export interface ComputeTranscriptFigure {
  readonly contentHash: string;
  readonly kind: "image" | "resource";
  readonly mediaType: string;
}

const MAXIMUM_TRANSCRIPT_CHARACTERS = 30_000;
/** Of a cut transcript, 8 parts of 30 come from its start; its end usually holds the result. */
const TRANSCRIPT_HEAD_SHARE = 8 / 30;

const NOTICES: Partial<Record<string, string>> = {
  "session-restarted": "[session restarted]",
  "execution-interrupted": "[run interrupted]",
  "session-lost": "[session lost]",
  "output-truncated": "[output truncated]",
  "input-unsupported": "[input not supported]",
  "runtime-warning": "[runtime warning]",
};
/** Events that say output was lost or the run did not go as written; a cut keeps them. */
const INTEGRITY_EVENTS = new Set([
  "session-restarted",
  "execution-interrupted",
  "session-lost",
  "output-truncated",
]);

/** Text kept as JSON is read back as text: a string, or lines joined. */
function jsonText(json: string): string {
  try {
    const value = parseJsonLossless(json);
    if (typeof value === "string") return value;
    if (Array.isArray(value) && value.every((line) => typeof line === "string"))
      return value.join("");
  } catch {
    // Kept as written.
  }
  return json;
}

function representationText(representation: ComputeRepresentation): AgentRepresentation {
  const { data, mediaType } = representation;
  return {
    mediaType,
    text:
      data._tag === "text"
        ? data.text
        : data._tag === "json"
          ? isJsonMediaType(mediaType)
            ? data.json
            : jsonText(data.json)
          : null,
  };
}

/** A run's projected outputs as records, with each figure that can be attached numbered. */
function transcriptRecords(outputs: ReadonlyArray<ComputeProjectedOutput>): {
  readonly records: ReadonlyArray<AgentOutputRecord<number>>;
  readonly figures: ReadonlyArray<ComputeTranscriptFigure>;
} {
  const figures: ComputeTranscriptFigure[] = [];
  const figure = (candidate: ComputeTranscriptFigure) => figures.push(candidate) - 1;
  const records: AgentOutputRecord<number>[] = [];
  for (const output of outputs) {
    switch (output._tag) {
      case "stream":
        records.push({ _tag: "stream", channel: output.stream, text: output.text });
        break;
      case "diagnostic":
        records.push({
          _tag: "error",
          name: output.diagnostic.errorName,
          message: output.diagnostic.message,
          traceback: output.diagnostic.traceback,
        });
        break;
      case "image":
        records.push({
          _tag: "image",
          mediaType: output.mediaType,
          figure:
            output.mediaType === "image/png"
              ? figure({
                  contentHash: output.contentHash,
                  kind: "image",
                  mediaType: output.mediaType,
                })
              : null,
        });
        break;
      case "representation": {
        const representations = output.bundle.representations;
        const raster = RASTER_IMAGE_TYPES.map((type) =>
          representations.find((entry) => entry.mediaType === type),
        ).find((entry) => entry !== undefined);
        records.push({
          _tag: "display",
          representations: representations.map(representationText),
          figure:
            raster?.data._tag === "resource"
              ? figure({
                  contentHash: raster.data.contentHash,
                  kind: "resource",
                  mediaType: raster.mediaType,
                })
              : null,
        });
        break;
      }
      case "system": {
        const notice = NOTICES[output.event];
        if (notice !== undefined)
          records.push({
            _tag: "notice",
            text: output.detail === null ? notice : `${notice.slice(0, -1)}: ${output.detail}]`,
            integrity: INTEGRITY_EVENTS.has(output.event),
          });
        break;
      }
    }
  }
  return { records, figures };
}

/** A run's outputs read once: the figures to attach, and the records the text is written from. */
export interface PreparedTranscript {
  readonly records: ReadonlyArray<AgentOutputRecord<number>>;
  readonly figures: ReadonlyArray<ComputeTranscriptFigure>;
}

export const prepareTranscript = (outputs: ReadonlyArray<ComputeOutput>): PreparedTranscript =>
  transcriptRecords(projectComputeOutputs(outputs));

/**
 * The run as text. `attached` holds, per figure of the prepared transcript, whether it was
 * attached; attached figures are numbered in attachment order and the rest say they are not.
 */
export function computeTranscript(
  outputs: ReadonlyArray<ComputeOutput> | PreparedTranscript,
  options: { readonly attached?: ReadonlyArray<boolean>; readonly corruptLineCount?: number } = {},
): ComputeTranscript {
  const { records, figures } = "records" in outputs ? outputs : prepareTranscript(outputs);
  const numbers = new Map<number, number>();
  for (const [index, attached] of (options.attached ?? []).entries())
    if (attached) numbers.set(index, numbers.size + 1);
  const corrupt = options.corruptLineCount ?? 0;
  const withLoss: ReadonlyArray<AgentOutputRecord<number>> =
    corrupt > 0
      ? [
          ...records,
          {
            _tag: "notice",
            text: `[transcript incomplete: ${corrupt} stored output record${corrupt === 1 ? " was" : "s were"} unreadable]`,
            integrity: true,
          },
        ]
      : records;
  const { text } = agentOutputText(withLoss, {
    budget: MAXIMUM_TRANSCRIPT_CHARACTERS,
    headShare: TRANSCRIPT_HEAD_SHARE,
    figureNumber: (index) => numbers.get(index) ?? null,
  });
  return { text, figures };
}
