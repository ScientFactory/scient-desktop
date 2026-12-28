import { ComputeCitation } from "@t3tools/contracts/fileCitations";
import * as Schema from "effect/Schema";
import { citationLinkCodec } from "./citationLink.ts";

/**
 * Compute quotes in prompt text: `[Compute quote](scient-compute-citation://v1/?data=…)`.
 * Kept apart from file and PDF quotes so each kind owns its link format.
 */
export const COMPUTE_CITATION_PROTOCOL = "scient-compute-citation";
export const computeCitationLink = citationLinkCodec(
  COMPUTE_CITATION_PROTOCOL,
  "Compute",
  Schema.decodeUnknownOption(ComputeCitation),
);
export const {
  format: formatComputeCitationHref,
  serialize: serializeComputeCitation,
  parse: parseComputeCitationHref,
} = computeCitationLink;

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** "Console", "fit.py", or "analysis.ipynb · Cell 3". */
export function computeCitationPlaceLabel(citation: ComputeCitation): string {
  const { place } = citation;
  if (place._tag === "cell") return `${fileName(place.path)} · Cell ${place.number}`;
  if (place._tag === "session") return "Session messages";
  return place.path === null ? "Console" : fileName(place.path);
}

export function computeCitationLabel(citation: ComputeCitation): string {
  const preview = (citation.comment?.trim() || citation.text).replace(/\s+/g, " ").trim();
  const excerpt = preview.length > 64 ? `${preview.slice(0, 64)}…` : preview;
  return `${computeCitationPlaceLabel(citation)} · ${excerpt}`;
}

/**
 * What the agent sees: the text, the ids its tools take to read the rest, and the workspace they
 * belong to, which may no longer be the conversation's.
 */
export function computeCitationForProvider(citation: ComputeCitation) {
  const { place } = citation;
  return {
    kind: "compute" as const,
    environmentId: citation.environmentId,
    workspaceRoot: citation.cwd,
    place:
      place._tag === "cell"
        ? { type: "cell" as const, path: place.path, cell: place.cellId, number: place.number }
        : place._tag === "file-run"
          ? { type: "file-run" as const, path: place.path, run: place.runId }
          : place._tag === "session"
            ? { type: "session" as const, session: place.sessionId }
            : {
                type: "run" as const,
                session: place.sessionId,
                run: place.executionId,
                ...(place.path === null ? {} : { path: place.path }),
              },
    text: citation.text,
    ...(citation.comment === undefined ? {} : { comment: citation.comment }),
  };
}

export const COMPUTE_CITATION_PROVIDER_NOTE =
  "Compute quotes give text from a run or a notebook cell, or the code of the run or cell asked about. Read a run in full, with its errors and figures, with scient_compute_output (session, run), or a file-run with scient_compute_run_file (path, run). Read a cell with its output with scient_notebook_read (path, cells). Those tools read the current workspace, so a quote from another workspaceRoot may not be readable there, and the same path there may be a different notebook. A notebook may have changed since the quote was taken. A session quote is that session's own message, such as a start-up error, given in full.";
