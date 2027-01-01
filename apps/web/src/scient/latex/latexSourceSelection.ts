import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { FileCitation } from "@t3tools/contracts/fileCitations";

const revisions = new Map<string, string>();
export function latexCitationRevision(source: string) {
  const cached = revisions.get(source);
  if (cached) return cached;
  const revision = `sha256:${bytesToHex(sha256(new TextEncoder().encode(source)))}`;
  if (revisions.size >= 4) revisions.delete(revisions.keys().next().value!);
  revisions.set(source, revision);
  return revision;
}

export interface LatexSourceOwner {
  readonly path: string;
  readonly rootRelativePath: string;
  readonly source: string;
  readonly baselineSource: string;
  readonly from: number;
  readonly to: number;
  readonly precise?: boolean;
}

export type ResolveLatexSourceOwner = (
  source: string,
  from: number,
  to: number,
) => LatexSourceOwner | null;

/** A moved quote is accepted only when its enclosing source and context identify one location. */
export function resolveLatexCitationSource(source: string, citation: FileCitation) {
  if (!citation.latex) return null;
  const length = citation.sourceEnd - citation.sourceStart;
  const matches = (from: number) =>
    from >= 0 &&
    from + length <= source.length &&
    latexCitationRevision(source.slice(from, from + length)) === citation.latex!.sourceHash;
  if (latexCitationRevision(source) === citation.revision)
    return matches(citation.sourceStart)
      ? { from: citation.sourceStart, to: citation.sourceEnd }
      : null;
  const candidates: number[] = [];
  if (!citation.prefix) {
    if (matches(0)) candidates.push(0);
  } else {
    for (
      let at = source.indexOf(citation.prefix);
      at >= 0;
      at = source.indexOf(citation.prefix, at + 1)
    ) {
      const from = at + citation.prefix.length;
      if (
        source.slice(from + length, from + length + citation.suffix.length) === citation.suffix &&
        matches(from)
      )
        candidates.push(from);
      if (candidates.length > 1) return null;
    }
  }
  return candidates.length === 1 ? { from: candidates[0]!, to: candidates[0]! + length } : null;
}
