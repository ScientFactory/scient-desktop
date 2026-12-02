import type {
  ScientReferenceCheckReport,
  ScientReferenceFinding,
} from "@scientfactory/scient-sources";
import { msg, plural, part } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export function targetLabel(value: string, resolve: MessageResolver = m): string {
  return value === "library"
    ? resolve(msg({ context: "the personal Library of sources" })`Library`)
    : value;
}

const GROUPS = [
  { severity: "problem", title: msg({ context: "reference check findings" })`Problems` },
  { severity: "warning", title: msg({ context: "reference check findings" })`Warnings` },
  { severity: "note", title: msg({ context: "reference check findings" })`Notes` },
] as const;

export function findingGroups(
  findings: ReadonlyArray<ScientReferenceFinding>,
  resolve: MessageResolver = m,
) {
  return GROUPS.flatMap((group) => {
    const members = findings.filter((finding) => finding.severity === group.severity);
    return members.length > 0 ? [{ title: resolve(group.title), findings: members }] : [];
  });
}

/** One headline and the lines that say what the check could not cover. */
export function referenceCheckSummary(
  report: ScientReferenceCheckReport,
  active: ReadonlyArray<ScientReferenceFinding>,
  resolve: MessageResolver = m,
): { readonly headline: string; readonly details: ReadonlyArray<string> } {
  const problems = active.filter((finding) => finding.severity === "problem").length;
  const warnings = active.filter((finding) => finding.severity === "warning").length;
  const notes = active.length - problems - warnings;
  const references = report.references;
  const found = [
    problems > 0
      ? resolve(
          msg`${plural({ count: problems }, { one: part`${{ count: problems }} problem`, other: part`${{ count: problems }} problems` })}`,
        )
      : null,
    warnings > 0
      ? resolve(
          msg`${plural({ count: warnings }, { one: part`${{ count: warnings }} warning`, other: part`${{ count: warnings }} warnings` })}`,
        )
      : null,
    notes > 0
      ? resolve(
          msg`${plural({ count: notes }, { one: part`${{ count: notes }} note`, other: part`${{ count: notes }} notes` })}`,
        )
      : null,
  ].filter((part): part is string => part !== null);
  const headline =
    report.references === 0
      ? resolve(msg("No references found."))
      : found.length === 0
        ? resolve(
            msg`${plural({ count: references }, { one: part`No problems found in ${{ count: references }} reference.`, other: part`No problems found in ${{ count: references }} references.` })}`,
          )
        : resolve(
            msg`${plural({ count: references }, { one: part`${{ found: found.join(", ") }} in ${{ count: references }} reference.`, other: part`${{ found: found.join(", ") }} in ${{ count: references }} references.` })}`,
          );
  return {
    headline,
    details: [
      ...(report.noIdentifier === 1
        ? [
            resolve(
              msg(
                "1 reference has no DOI, PMID, arXiv ID or ISBN, so only its fields were checked.",
              ),
            ),
          ]
        : report.noIdentifier > 1
          ? [
              resolve(
                msg`${{ count: report.noIdentifier }} references have no DOI, PMID, arXiv ID or ISBN, so only their fields were checked.`,
              ),
            ]
          : []),
      ...report.notes,
      ...(report.omittedFindings > 0
        ? [
            resolve(
              msg`${plural({ count: report.omittedFindings }, { one: part`${{ count: report.omittedFindings }} more finding is not shown.`, other: part`${{ count: report.omittedFindings }} more findings are not shown.` })}`,
            ),
          ]
        : []),
    ],
  };
}
