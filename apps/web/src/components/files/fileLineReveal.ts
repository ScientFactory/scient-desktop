import type { FileCitation } from "@t3tools/contracts/fileCitations";
import { resolveSourceCitation } from "~/scient/fileSurfaces/sourceCitation";
import { sourcePosition } from "~/scient/math/input/sourceAdapter";

/** The rendered source owns the reveal target; the recorded line is only a fallback. */
export function resolveFileRevealLine(
  contents: string,
  requestedLine: number | null,
  citation?: FileCitation,
  complete = true,
): number | null {
  if (citation?.sourceSelection) {
    const match = resolveSourceCitation(contents, citation);
    if (match) return sourcePosition(contents, match.from).line + 1;
  }
  const fallbackLine = citation?.sourceSelection ? citation.startLine : requestedLine;
  if (fallbackLine === null) return null;
  const trailingBreak = complete
    ? 0
    : contents.endsWith("\r\n")
      ? 2
      : /[\r\n]$/.test(contents)
        ? 1
        : 0;
  const end = contents.length - trailingBreak;
  let lineCount = 1;
  for (let index = 0; index < end && lineCount < fallbackLine; index += 1) {
    const character = contents.charCodeAt(index);
    if (character === 10) {
      lineCount += 1;
    } else if (character === 13) {
      lineCount += 1;
      if (contents.charCodeAt(index + 1) === 10) index += 1;
    }
  }
  return lineCount >= fallbackLine ? Math.max(1, fallbackLine) : complete ? lineCount : null;
}

interface LineGeometry {
  readonly top: number;
  readonly height: number;
}

interface CenteredFileLineScrollInput {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly fileTop: number;
  readonly estimatedLine: LineGeometry;
  readonly renderedLine?: LineGeometry;
}

export function resolveCenteredFileLineScrollTop(input: CenteredFileLineScrollInput): number {
  const lineTop =
    input.renderedLine === undefined
      ? input.fileTop + input.estimatedLine.top
      : input.scrollTop + input.renderedLine.top - input.viewportTop;
  const lineHeight = input.renderedLine?.height ?? input.estimatedLine.height;
  const centeredTop = Math.max(0, lineTop - Math.max(0, (input.viewportHeight - lineHeight) / 2));
  return Math.min(centeredTop, Math.max(0, input.scrollHeight - input.viewportHeight));
}
