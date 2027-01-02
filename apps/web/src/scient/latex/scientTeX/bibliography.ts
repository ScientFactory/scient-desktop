import { withoutComments } from "../latexAuthoringModel";

export function bibliographyOptions(setup: string) {
  const source = withoutComments(setup);
  const biblatex = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bbiblatex\b/u.test(
    source,
  );
  const natbib = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bnatbib\b/u.test(
    source,
  );
  const linked = /\\addbibresource\b/u.test(source);
  return { biblatex, natbib, linked, styled: /\\bibliographystyle\b/u.test(source) };
}
