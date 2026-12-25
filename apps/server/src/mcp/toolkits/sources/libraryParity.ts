import type { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import type { ScientSourcesHttpCommandTag } from "@t3tools/contracts/clientRpcPermissions";
import type { ScientSourcesLibraryOrganizeAction } from "@t3tools/contracts/scientSources";
import type * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import type { ScientAnnotationsToolkit } from "../annotations/tools.ts";
import type { ScientReferencesToolkit } from "../references/tools.ts";
import type { ScientSystematicReviewsToolkit } from "../systematicReviews/tools.ts";
import type { ScientSourcesToolkit } from "./tools.ts";

export type LibraryToolName =
  | keyof typeof ScientSourcesToolkit.tools
  | keyof typeof ScientReferencesToolkit.tools
  | keyof typeof ScientSystematicReviewsToolkit.tools
  | keyof typeof ScientAnnotationsToolkit.tools;

type EnvironmentGroups =
  typeof EnvironmentHttpApi extends HttpApi.HttpApi<string, infer Groups> ? Groups : never;
type EndpointTag<Group extends string> = Group extends string
  ? `${Group}.${HttpApiEndpoint.Identifier<HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<EnvironmentGroups, Group>>>}`
  : never;

/** Every endpoint of these groups is the Library's, except PDF saving, which is the PDF editor's. */
export const LIBRARY_ENDPOINT_GROUPS = ["scientSources", "scientPdf", "scientReferences"] as const;
export const NON_LIBRARY_ENDPOINTS = ["scientPdf.save"] as const;

export type LibraryReadEndpointTag = Exclude<
  EndpointTag<(typeof LIBRARY_ENDPOINT_GROUPS)[number]>,
  ScientSourcesHttpCommandTag | (typeof NON_LIBRARY_ENDPOINTS)[number]
>;

/** `input` names the tool parameter that selects this variant, when the tool does more than this. */
export interface LibraryAgentTool {
  readonly tool: LibraryToolName;
  readonly input?: string;
}

export type LibraryParityEntry =
  | { readonly kind: "tool"; readonly tools: readonly [LibraryAgentTool, ...LibraryAgentTool[]] }
  | { readonly kind: "flow-step"; readonly tool: LibraryToolName; readonly reason: string }
  | { readonly kind: "upload"; readonly tool: LibraryToolName; readonly reason: string }
  | { readonly kind: "display"; readonly reason: string }
  | { readonly kind: "gap"; readonly reason: string };

const tool = (name: LibraryToolName, input?: string): LibraryParityEntry => ({
  kind: "tool",
  tools: [input === undefined ? { tool: name } : { tool: name, input }],
});

/** Every Library change command and the agent tool with the same power. */
export const LIBRARY_COMMAND_PARITY: Record<ScientSourcesHttpCommandTag, LibraryParityEntry> = {
  // The tool's `link` saves from an address alone, as a link's card does.
  "scientSources.savePage": tool("scient_sources_save_page"),
  "scientSources.updateMetadata": tool("scient_sources_update"),
  "scientSources.updateNote": tool("scient_sources_note_update"),
  // The library note tool sets the personal note; the project note is organize pin's note.
  "scientSources.updatePersonalNote": tool("scient_sources_note_update"),
  // Library mode only: the update tool's readingStatus and starred.
  "scientSources.setReadingState": tool("scient_sources_update"),
  "scientSources.refreshMetadata": tool("scient_sources_check", "refresh"),
  "scientSources.remove": tool("scient_sources_remove"),
  "scientSources.organize": tool("scient_sources_organize"),
  "scientSources.systematicReviewChange": tool("scient_sources_systematic_review_update"),
  "scientSources.systematicReviewConflict": tool("scient_sources_systematic_review_update"),
  "scientSources.bulkUpdate": tool("scient_sources_bulk_update"),
  "scientSources.addByIdentifier": tool("scient_sources_add", "identifierList"),
  "scientSources.restore": tool("scient_sources_restore"),
  // Organize restore-library, put-back-library and cancel-restore.
  "scientSources.libraryRestore": tool("scient_sources_organize"),
  "scientSources.deletePermanently": tool("scient_sources_remove", "permanent"),
  "scientSources.revert": tool("scient_sources_revert"),
  "scientSources.localPdfUpload": {
    kind: "upload",
    tool: "scient_sources_add",
    reason: "Sends a dropped PDF's bytes; the tool adds a project PDF by pdfRelativePath.",
  },
  "scientSources.localBeginImport": tool("scient_sources_add", "pdfRelativePath"),
  "scientSources.localDiscard": {
    kind: "flow-step",
    tool: "scient_sources_add",
    reason: "Drops uploaded PDFs the user chose not to add; the tool adds in one call.",
  },
  "scientSources.fileImport": {
    kind: "upload",
    tool: "scient_sources_import_file",
    reason: "Sends a chosen reference file's bytes; the tool imports a project file by path.",
  },
  "scientSources.beginImport": tool("scient_sources_zotero_import", "itemKeys"),
  "scientSources.beginScopedImport": tool("scient_sources_zotero_import", "collectionKey"),
  "scientSources.zoteroRefresh": tool("scient_sources_zotero_refresh"),
  "scientSources.zoteroSend": tool("scient_sources_zotero_send"),
  "scientSources.advanceImport": {
    kind: "flow-step",
    tool: "scient_sources_zotero_import",
    reason: "Moves a running import to its next batch; the tool imports up to 500 in one call.",
  },
  "scientSources.cancelImport": {
    kind: "flow-step",
    tool: "scient_sources_zotero_import",
    reason: "Stops a running import between batches; the tool's call ends on its own.",
  },
  "scientSources.retryImport": {
    kind: "flow-step",
    tool: "scient_sources_zotero_import",
    reason: "Retries failed items of a running import; the tool is called again with itemKeys.",
  },
  "scientSources.syncBibliography": tool("scient_sources_bibliography"),
  "scientSources.citationStyleSet": tool("scient_sources_bibliography", "citationStyle"),
  "scientPdf.annotationsMutate": {
    kind: "tool",
    tools: [
      { tool: "scient_annotations_add" },
      { tool: "scient_annotations_update" },
      { tool: "scient_annotations_remove" },
      { tool: "scient_annotations_restore", input: "toRevision" },
    ],
  },
  "scientReferences.resolve": tool("scient_references_resolve"),
};

type OrganizeAction = ScientSourcesLibraryOrganizeAction["action"];

/**
 * Every Library-only organize action and the actions of the library organize tool that do the
 * same, or why an agent needs none (`exempt`) or has none yet (`gap`).
 */
export const LIBRARY_ORGANIZE_ACTION_PARITY: Record<
  OrganizeAction,
  | readonly [OrganizeAction, ...OrganizeAction[]]
  | { readonly kind: "exempt" | "gap"; readonly reason: string }
> = {
  "promote-library": ["promote-library"],
  "move-papers": ["move-papers"],
  "edit-library": ["edit-library"],
  pin: ["pin"],
  unpin: ["unpin"],
  // The panel's batch of the tool's pin and unpin.
  "change-pins": ["pin", "unpin"],
  merge: ["merge"],
  "undo-merge": ["undo-merge"],
  "mark-distinct": ["mark-distinct"],
  "clear-distinct": ["clear-distinct"],
  "move-back": ["move-back"],
  "dismiss-move-summary": ["dismiss-move-summary"],
  "retry-move": {
    kind: "exempt",
    reason: "Every change an agent makes runs a failed move again first.",
  },
  "dismiss-notice-changes": {
    kind: "exempt",
    reason:
      "\"I have seen these\" is the person's; an agent reads each source's notices and their history.",
  },
  "link-pin": ["link-pin"],
  "unlink-pin": ["unlink-pin"],
  "keep-pin-separate": ["keep-pin-separate"],
  "clear-pin-separate": ["clear-pin-separate"],
  "restore-pre-move": ["restore-pre-move"],
  // Packages use the same environment authority and canonical path checks for person and agent.
  "export-package": ["export-package"],
  "import-package": ["import-package"],
  "undo-import": ["undo-import"],
  "list-package-imports": ["list-package-imports"],
  "list-packages": {
    kind: "exempt",
    reason: "Agents find package folders with their own file tools.",
  },
  "back-up-library": ["back-up-library"],
  "add-from-library": ["add-from-library"],
  "undo-join": ["undo-join"],
  "take-from-library": {
    kind: "gap",
    reason:
      "Taking a note, a PDF or a whole paper from the other Library needs the join's differences with their fingerprints, which the list tool does not read.",
  },
};

/** Every Library read endpoint and the agent tool that reads the same thing. */
export const LIBRARY_READ_PARITY: Record<LibraryReadEndpointTag, LibraryParityEntry> = {
  "scientSources.overview": {
    kind: "tool",
    tools: [{ tool: "scient_sources_list" }, { tool: "scient_sources_collections" }],
  },
  "scientSources.detail": tool("scient_sources_get"),
  "scientSources.attachmentPreview": {
    kind: "display",
    reason:
      "Serves a PDF's bytes to the viewer; agents read its text with scient_sources_read_text.",
  },
  "scientSources.fullTextSearch": tool("scient_sources_search"),
  "scientSources.linkSource": {
    kind: "display",
    reason: "Matches the preview to a Library source.",
  },
  "scientSources.linkPreview": { kind: "display", reason: "Displays a public link card." },
  "scientSources.journalIcon": { kind: "display", reason: "Serves a journal's icon for display." },
  // The Library's list tool takes `recentChanges`, as it takes `duplicates`.
  "scientSources.recentChanges": tool("scient_sources_list"),
  "scientSources.sourceUses": tool("scient_sources_get", "uses"),
  // What a document's keys name, with its bibliographies: the check reports a key its
  // bibliography gives to another work than the project's, and the get tool's `uses` lists them.
  "scientSources.sourceCitationKeys": {
    kind: "tool",
    tools: [{ tool: "scient_references_check" }, { tool: "scient_sources_get", input: "uses" }],
  },
  "scientSources.trash": tool("scient_sources_list", "inTrash"),
  "scientSources.systematicReviews": tool("scient_sources_systematic_reviews"),
  "scientSources.systematicReview": tool("scient_sources_systematic_reviews", "reviewId"),
  "scientSources.systematicReviewConflicts": tool("scient_sources_systematic_reviews", "reviewId"),
  // Library mode only: the list tool's duplicates.
  "scientSources.duplicates": tool("scient_sources_list"),
  "scientSources.moveStatus": tool("scient_sources_list"),
  // The Library's list tool takes `libraryCopies`.
  "scientSources.backupStatus": tool("scient_sources_list"),
  "scientSources.revisions": tool("scient_sources_get"),
  "scientSources.zoteroStatus": tool("scient_sources_zotero_browse"),
  "scientSources.zoteroLibrary": tool("scient_sources_zotero_browse"),
  "scientSources.zoteroCollections": tool("scient_sources_zotero_browse"),
  "scientSources.preflight": {
    kind: "flow-step",
    tool: "scient_sources_zotero_import",
    reason: "Shows duplicates before an import; the tool reports them as skipped items.",
  },
  "scientSources.export": tool("scient_sources_export"),
  "scientSources.citationStyles": tool("scient_sources_list", "citationStyles"),
  "scientPdf.annotationsForDocument": tool("scient_annotations_read"),
  "scientPdf.annotationsForSource": tool("scient_annotations_read"),
  "scientReferences.documents": {
    kind: "flow-step",
    tool: "scient_references_check",
    reason: "Lists files the user can pick to check; the tool takes the file's path.",
  },
  "scientReferences.check": tool("scient_references_check"),
};
