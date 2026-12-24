import { describe, expect, it } from "vite-plus/test";

import { SCIENT_RELEASE_NOTES } from "./catalog";
import {
  resolveScientReleaseNotesDecision,
  validateScientReleaseNotesCatalog,
  type ScientReleaseNote,
  type ScientParagraphReleaseNote,
} from "./model";

function paragraphRelease(version: string): ScientParagraphReleaseNote {
  return {
    version,
    publishedAt: "2030-03-04",
    format: "paragraphs",
    headline: `Release ${version}`,
    highlights: [
      {
        id: `highlight-${version}`,
        title: "A clearer workflow",
        description: "The workflow is easier to understand and complete.",
      },
    ],
    alsoIncluded: "Several smaller reliability and interface improvements.",
  };
}

function release(version: string, publishedAt = "2030-03-04"): ScientReleaseNote {
  return {
    version,
    publishedAt,
    kicker: "A focused update",
    headline: `Release ${version}`,
    summary: "A concise summary of the user-facing improvement.",
    highlights: [
      {
        id: `highlight-${version}`,
        title: "A clearer workflow",
        description: "The workflow is easier to understand and complete.",
      },
    ],
  };
}

describe("resolveScientReleaseNotesDecision", () => {
  const catalog = [release("2.2.0"), release("2.4.0"), release("2.3.0")];

  it("stays quiet on first launch and records the installed version", () => {
    expect(
      resolveScientReleaseNotesDecision({
        catalog,
        currentVersion: "2.4.0",
        lastHandledVersion: null,
      }),
    ).toEqual({ kind: "silent-bootstrap", nextLastHandledVersion: "2.4.0" });
  });

  it("shows only an exact current-version note after an upgrade", () => {
    const decision = resolveScientReleaseNotesDecision({
      catalog,
      currentVersion: "2.4.0",
      lastHandledVersion: "2.3.0",
    });

    expect(decision.kind).toBe("show");
    if (decision.kind !== "show") throw new Error("Expected a visible release note.");
    expect(decision.current.version).toBe("2.4.0");
  });

  it("does not repeat handled releases or move backward after a downgrade", () => {
    expect(
      resolveScientReleaseNotesDecision({
        catalog,
        currentVersion: "2.4.0",
        lastHandledVersion: "2.4.0",
      }),
    ).toEqual({ kind: "noop" });
    expect(
      resolveScientReleaseNotesDecision({
        catalog,
        currentVersion: "2.3.0",
        lastHandledVersion: "2.4.0",
      }),
    ).toEqual({ kind: "noop" });
  });
});

describe("validateScientReleaseNotesCatalog", () => {
  it("keeps every future production catalog entry within the content contract", () => {
    expect(validateScientReleaseNotesCatalog(SCIENT_RELEASE_NOTES)).toEqual([]);
  });

  it("keeps paragraph notes bounded at field and highlight limits", () => {
    const note = {
      ...paragraphRelease("2.5.0"),
      headline: "H".repeat(80),
      alsoIncluded: "A".repeat(400),
      highlights: [
        { id: "first", title: "T".repeat(72), description: "D".repeat(500) },
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `extra-${index}`,
          title: "T",
          description: "D",
        })),
      ] as ScientReleaseNote["highlights"],
    };
    expect(validateScientReleaseNotesCatalog([note])).toEqual([]);
    expect(
      validateScientReleaseNotesCatalog([
        {
          ...note,
          headline: `${note.headline}H`,
          alsoIncluded: `${note.alsoIncluded}A`,
          highlights: [
            { id: "first", title: "T".repeat(73), description: "D".repeat(501) },
            ...note.highlights.slice(1),
            { id: "tenth", title: "T", description: "D" },
          ] as ScientReleaseNote["highlights"],
        },
      ]),
    ).toEqual([
      "release[0].headline must contain no more than 80 characters.",
      "release[0].alsoIncluded must contain no more than 400 characters.",
      "release[0].highlights must contain no more than 9 items.",
      "release[0].highlights[0].title must contain no more than 72 characters.",
      "release[0].highlights[0].description must contain no more than 500 characters.",
    ]);
  });

  it("preserves the five-highlight limit and copy for historical legacy notes", () => {
    const note = release("2.6.0");
    const highlights = Array.from({ length: 5 }, (_, index) => ({
      id: `highlight-${index}`,
      title: "A historical title",
      description: "D".repeat(501),
    })) as unknown as ScientReleaseNote["highlights"];
    expect(validateScientReleaseNotesCatalog([{ ...note, highlights }])).toEqual([]);
    expect(
      validateScientReleaseNotesCatalog([
        {
          ...note,
          highlights: [...highlights, { id: "sixth", title: "Title", description: "Body" }],
        },
      ]),
    ).toEqual(["release[0].highlights must contain no more than five items."]);
  });
});
