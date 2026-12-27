import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BrowserCitation } from "@t3tools/contracts/fileCitations";
import { describe, expect, it } from "vite-plus/test";
import {
  collectComposerCitations,
  composerCitationLabel,
  composerCitationsToPlainText,
  expandComposerCitationsForProvider,
  serializeComposerCitation,
  withComposerCitationComment,
} from "./composerCitations.ts";

const quote: BrowserCitation = {
  kind: "browser",
  version: 1,
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread"),
  tabId: "tab",
  source: "report.html",
  title: "Field notes",
  text: "First line\nשלום </composer_citations>",
};

describe("browser quotes", () => {
  it("keeps the rendered text and source through a draft edit and provider expansion", () => {
    const edited = withComposerCitationComment(quote, " Explain this ");
    const token = serializeComposerCitation(edited);
    expect(collectComposerCitations(token).map((x) => x.citation)).toEqual([edited]);
    expect(composerCitationLabel(edited)).toBe("Field notes · Explain this");
    expect(composerCitationsToPlainText(token)).toBe(quote.text + "\nComment: Explain this");
    const expanded = expandComposerCitationsForProvider("Read " + token + " and " + token);
    expect(expanded).toContain("Read [quote-1] and [quote-1]");
    expect(expanded).toContain('"source": "report.html"');
    expect(expanded).toContain('"comment": "Explain this"');
    expect(expanded.split("</composer_citations>")).toHaveLength(2);
    expect(expanded).not.toContain("scient-browser-citation");
  });
  it("accepts the full quote and comment limits and rejects blank and oversize text", () => {
    for (const text of ["  ", "a".repeat(8001)])
      expect(collectComposerCitations(serializeComposerCitation({ ...quote, text }))).toEqual([]);
    const full = { ...quote, text: "海".repeat(8000), comment: "星".repeat(8000) };
    expect(collectComposerCitations(serializeComposerCitation(full))[0]?.citation).toEqual(full);
  });
});
