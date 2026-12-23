import type { JSONContent } from "@tiptap/core";
import type { LatexVisualDocument, LatexVisualDocumentChange } from "./latexVisualDocument";
import type { LatexReferenceChoice } from "./latexAuthoringModel";
import type { LatexBlockOrigins } from "./latexBlockOrigins";

export type VisualProcessingInput =
  | { kind: "project"; source: string; setupSource: string }
  | {
      kind: "change";
      source: string;
      snapshotId: string;
      localBase?: string | undefined;
      liveDefinitions?: boolean;
      setupSource: string;
      projection: LatexVisualDocument;
      content: JSONContent;
      /** Which block each block of `content` was (`latexBlockOrigins`). */
      origins?: LatexBlockOrigins | null;
      rootSource: string | null;
      allowRootUpdates: boolean;
    }
  | { kind: "references"; source: string }
  | { kind: "bibliography"; source: string; path: string };

export type VisualProcessingOutput =
  | { kind: "project"; projection: LatexVisualDocument; projectionBytes?: number }
  | {
      kind: "change";
      snapshotId: string;
      change: LatexVisualDocumentChange | null;
      notices: string[];
    }
  | { kind: "references"; choices: LatexReferenceChoice[] }
  | { kind: "bibliography"; choices: LatexReferenceChoice[] };

export type VisualChangeInput = Extract<VisualProcessingInput, { kind: "change" }>;
export type VisualChangeDelta = Omit<VisualChangeInput, "kind" | "source" | "projection"> & {
  kind: "change-delta";
  base: number;
  prefix: number;
  suffix: number;
};

export type VisualProcessingRequest = {
  id: number;
  input: VisualProcessingInput | VisualChangeDelta;
};

/** Elide only exact input identities. A distinct parsed node and sourceNode
 * still travel with their mapping, even if they print the same text. */
export function visualChangeReply(
  input: VisualChangeInput,
  change: LatexVisualDocumentChange | null,
  notices: string[],
) {
  const snapshotId = input.snapshotId;
  if (!change || change.projection.content !== input.content)
    return { kind: "change" as const, snapshotId, notices, change };
  const {
    projection: { content, blocks, ...metadata },
    ...edit
  } = change;
  return {
    kind: "accepted" as const,
    snapshotId,
    notices,
    edit,
    metadata,
    blocks: blocks.map((block, i) =>
      block.node === content.content?.[i] ? { ...block, node: null } : block,
    ),
  };
}

export type VisualProcessingReply = {
  id: number;
  output: VisualProcessingOutput | ReturnType<typeof visualChangeReply> | null;
  needsFull?: boolean;
  retained?: boolean;
};
