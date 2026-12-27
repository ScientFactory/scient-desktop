import { pandocCitationItems } from "@scientfactory/scient-sources";
import type { ScientSourcesOverviewResult } from "@t3tools/contracts/scientSources";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { resolveCitationEntries } from "./citationNavigationModel";
import {
  filterLibraryCitations,
  libraryCitationCandidates,
  libraryLatexCitationChoices,
} from "./libraryCitations";

describe("Library citations", () => {
  it("opens a source by a key it kept after a merge, offering the source once", () => {
    // Only the fields the candidates read; an overview record has many more.
    const record = {
      sourceId: "soil",
      citationKey: "soil2021",
      alsoCitedAs: ["oldsoil", "soil2021"],
      creators: [{ creatorType: "author", familyName: "Ng", givenName: null, literalName: null }],
      issuedYear: 2021,
      title: "Soil carbon",
      attachments: [{ attachmentId: "pdf_soil", kind: "pdf", fileName: "soil.pdf" }],
    } as unknown as ScientSourcesOverviewResult["records"][number];
    const library = libraryCitationCandidates([record]);

    const [alias] = resolveCitationEntries(library, pandocCitationItems("@oldsoil, p. 3"));
    expect(alias?.candidate).toMatchObject({
      sourceId: "soil",
      citationKey: "oldsoil",
      label: "Ng 2021",
      pdf: { attachmentId: "pdf_soil", fileName: "soil.pdf" },
    });
    expect(alias?.item.locator).toBe("p. 3");
    expect(
      resolveCitationEntries(library, pandocCitationItems("@soil2021; @oldsoil")).map(
        (entry) => entry.candidate.sourceId,
      ),
    ).toEqual(["soil"]);

    // A new citation is offered the source's first key only.
    expect(filterLibraryCitations(library, "").map((item) => item.citationKey)).toEqual([
      "soil2021",
    ]);
    expect(filterLibraryCitations(library, "old")).toEqual([]);
    expect(
      libraryLatexCitationChoices(library, new Set(), mSource).map((item) => item.key),
    ).toEqual(["soil2021"]);
  });
});
