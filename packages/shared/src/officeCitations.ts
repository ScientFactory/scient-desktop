import { OfficeCitation } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { citationLinkCodec } from "./citationLink.ts";

/**
 * Office quotes in prompt text: `[Office quote](scient-office-citation://v1/?data=…)`.
 * Kept apart from file and PDF quotes so each kind owns its link format.
 */
export const OFFICE_CITATION_PROTOCOL = "scient-office-citation";
export const officeCitationLink = citationLinkCodec(
  OFFICE_CITATION_PROTOCOL,
  "Office",
  Schema.decodeUnknownOption(OfficeCitation),
);
export const {
  format: formatOfficeCitationHref,
  serialize: serializeOfficeCitation,
  parse: parseOfficeCitationHref,
} = officeCitationLink;

/** "report.docx · Page 3" or "talk.pptx · Slide 3". */
export function officeCitationPlaceLabel(citation: OfficeCitation): string {
  const name =
    "attachment" in citation
      ? citation.attachment.name
      : citation.path.slice(
          Math.max(citation.path.lastIndexOf("/"), citation.path.lastIndexOf("\\")) + 1,
        );
  return `${name} · ${citation.unit === "slide" ? "Slide" : "Page"} ${citation.page}`;
}

export function officeCitationLabel(citation: OfficeCitation): string {
  const preview = (citation.comment?.trim() || citation.text).replace(/\s+/g, " ").trim();
  const excerpt = preview.length > 64 ? `${preview.slice(0, 64)}…` : preview;
  return `${officeCitationPlaceLabel(citation)} · ${excerpt}`;
}

/** What the agent sees: the file, where in it, and the text. */
export function officeCitationForProvider(citation: OfficeCitation) {
  return {
    kind: "office" as const,
    environmentId: citation.environmentId,
    ...("attachment" in citation
      ? { attachment: citation.attachment.name }
      : { workspaceRoot: citation.cwd, path: citation.path }),
    [citation.unit]: citation.page,
    text: citation.text,
    ...(citation.comment === undefined ? {} : { comment: citation.comment }),
  };
}

export const OFFICE_CITATION_PROVIDER_NOTE =
  "Office quotes give text from a Word page or a PowerPoint slide as Scient's reader laid it out; the page number is the reader's, which can differ from Word's. Read the file itself for its full text; a quote naming an attachment is from a file attached to this conversation. The file may have changed since the quote was taken.";
