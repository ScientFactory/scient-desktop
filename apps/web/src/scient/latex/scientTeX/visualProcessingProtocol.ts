import type { LatexVisualDocument } from "../latexVisualDocument";
import type { LatexReferenceChoice } from "../latexAuthoringModel";

export type VisualProcessingInput =
  | { kind: "project"; source: string; setupSource: string; fragment?: "edit" | "preview" }
  | { kind: "references"; source: string }
  | { kind: "bibliography"; source: string; path: string };

export type VisualProcessingOutput =
  | { kind: "project"; projection: LatexVisualDocument; projectionBytes?: number }
  | { kind: "references"; choices: LatexReferenceChoice[] }
  | { kind: "bibliography"; choices: LatexReferenceChoice[] };

export type VisualProcessingRequest = {
  id: number;
  input: VisualProcessingInput;
};

export type VisualProcessingReply = {
  id: number;
  output: VisualProcessingOutput | null;
};
