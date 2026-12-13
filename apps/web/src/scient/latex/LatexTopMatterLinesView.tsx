import { useContext } from "react";

import { LatexLanguageContext } from "./LatexLanguageContext";
import { latexLanguageLabels } from "./latexLanguage";
import { LatexTextField } from "./LatexTextField";

const ignore = () => undefined;

/** Keywords and CCS concepts a class prints at `\maketitle`, drawn there and locked. */
export function LatexTopMatterLinesView({
  lines,
}: {
  lines: readonly { readonly name: string; readonly text: string }[];
}) {
  const labels = latexLanguageLabels(useContext(LatexLanguageContext));
  return lines.map((line, index) => {
    const label = line.name === "keywords" ? labels.keywords : labels.concepts;
    // acmart prints one "CCS Concepts" heading before a run of concepts.
    const continued = line.name === "ccsdesc" && lines[index - 1]?.name === "ccsdesc";
    return (
      // oxlint-disable-next-line react/no-array-index-key -- the lines are fixed for this projection
      <div key={index} className="scient-latex-keywords" data-top-matter={line.name}>
        {continued ? null : <strong>{label}</strong>}
        <LatexTextField
          aria-label={label}
          rows={1}
          disabled
          value={line.text}
          onValueChange={ignore}
        />
      </div>
    );
  });
}
