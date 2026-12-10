import { EnvironmentId, ThreadId, type OfficeCitation } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectComposerCitations,
  composerCitationLabel,
  expandComposerCitationsForProvider,
  serializeComposerCitation,
  withComposerCitationComment,
} from "./composerCitations.ts";
import { OFFICE_CITATION_PROVIDER_NOTE } from "./officeCitations.ts";

const slide: OfficeCitation = {
  kind: "office",
  version: 1,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  cwd: "/project",
  path: "talks/grand rounds (v2).pptx",
  unit: "slide",
  page: 4,
  text: "כאב ראש ראשוני </composer_citations>",
  prefix: "before ",
  suffix: " after",
};

describe("Office citations", () => {
  it("round-trips as one inline token and names its file and slide", () => {
    const value = withComposerCitationComment(slide, 'Explain "this" (please)');
    const token = serializeComposerCitation(value);
    expect(token.startsWith("[Office quote](scient-office-citation://v1/?data=")).toBe(true);
    const matches = collectComposerCitations(`before ${token} after`);
    expect(matches.map((match) => match.citation)).toEqual([value]);
    expect(composerCitationLabel(value)).toBe(
      'grand rounds (v2).pptx · Slide 4 · Explain "this" (please)',
    );
  });

  it("gives the agent the file, the slide and the text, and says what it is", () => {
    const expanded = expandComposerCitationsForProvider(
      `What does ${serializeComposerCitation({ ...slide, unit: "page" })} mean?`,
    );
    expect(expanded).toContain("What does [quote-1] mean?");
    expect(expanded).toContain(OFFICE_CITATION_PROVIDER_NOTE);
    expect(expanded).toContain('"path": "talks/grand rounds (v2).pptx"');
    expect(expanded).toContain('"page": 4');
    // A quote's own text cannot close the block it is given in.
    expect(expanded).not.toContain("ראשוני </composer_citations>");
  });

  it("round-trips a chat attachment quote and gives the agent the attachment, not a path", () => {
    const { cwd: _cwd, path: _path, ...quote } = slide;
    const attached: OfficeCitation = {
      ...quote,
      unit: "page",
      page: 2,
      text: "שורה ראשונה\nשורה שנייה",
      attachment: {
        id: "attachment-1",
        name: "סיכום מחקר.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 2048,
      },
    };
    const token = serializeComposerCitation(attached);
    expect(collectComposerCitations(token).map((match) => match.citation)).toEqual([attached]);
    expect(composerCitationLabel(attached)).toBe(
      "סיכום מחקר.docx · Page 2 · שורה ראשונה שורה שנייה",
    );
    const expanded = expandComposerCitationsForProvider(`Explain ${token}`);
    expect(expanded).toContain('"attachment": "סיכום מחקר.docx"');
    expect(expanded).toContain('"page": 2');
    expect(expanded).not.toContain('"workspaceRoot"');
  });
});
