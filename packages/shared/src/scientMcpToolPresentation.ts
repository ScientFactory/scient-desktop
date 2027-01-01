import type { T3McpToolDefinition } from "./t3McpToolPresentation.ts";

/** Summary groups for Scient's own tools in a collapsed work log. */
export type ScientMcpToolSummaryAction =
  // SCIENT-FORK:START — Scient Accounts: group account operations in the work log.
  | "scient-accounts"
  // SCIENT-FORK:END
  | "watch-run"
  | "unwatch-run"
  | "scient-skills"
  | "scient-sources"
  | "scient-documents"
  | "scient-overleaf"
  | "scient-custom-models"
  | "scient-compute"
  | "scient-transcription"
  | "scient-podcasts"
  | "scient-whatsapp";

function tool(
  labels: T3McpToolDefinition["labels"],
  summaryAction: T3McpToolDefinition["summaryAction"],
): T3McpToolDefinition {
  return { displayName: `${labels[0]} ${labels[3]}`, labels, icon: "scient", summaryAction };
}

/**
 * Work-log names for Scient's own tools. Every agent reaches them through
 * Scient's MCP server, so one table names them for every provider. Keys use
 * the shared resolver's canonical `t3_` prefix; agents call them `scient_*`.
 */
export const SCIENT_MCP_TOOLS = {
  // SCIENT-FORK:START
  watch_workflow_run: tool(["Watch", "Watching", "Watching", "a GitHub Actions run"], "watch-run"),
  unwatch_workflow_run: tool(
    ["Stop watching", "Unwatching", "Stopped watching", "a GitHub Actions run"],
    "unwatch-run",
  ),
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient Accounts: name account tools without exposing values.
  t3_accounts_list: tool(["List", "Listing", "Listed", "accounts"], "scient-accounts"),
  t3_account_sign_in: tool(
    ["Sign in", "Signing in", "Signed in", "to an account"],
    "scient-accounts",
  ),
  t3_account_credentials: tool(
    ["Prepare", "Preparing", "Prepared", "account credentials"],
    "scient-accounts",
  ),
  t3_account_request: tool(
    ["Request", "Requesting", "Requested", "with an account"],
    "scient-accounts",
  ),
  t3_account_find_profile: tool(
    ["Find", "Finding", "Found", "a browser profile for a page"],
    "scient-accounts",
  ),
  t3_account_browser_session: tool(
    ["Prepare", "Preparing", "Prepared", "a browser session"],
    "scient-accounts",
  ),
  t3_account_fill: tool(["Fill", "Filling", "Filled", "a saved field"], "scient-accounts"),
  t3_account_add: tool(["Ask for", "Asking for", "Asked for", "a key"], "scient-accounts"),
  t3_account_check: tool(["Check", "Checking", "Checked", "an account"], "scient-accounts"),
  t3_account_manage: tool(["Change", "Changing", "Changed", "an account"], "scient-accounts"),
  t3_browser_profiles: tool(
    ["Manage", "Managing", "Managed", "browser profiles"],
    "scient-accounts",
  ),
  t3_connector_setup: tool(["Set up", "Setting up", "Set up", "a connector"], "scient-accounts"),
  t3_connector_list: tool(["List", "Listing", "Listed", "connectors"], "scient-accounts"),
  t3_connector_add: tool(["Add", "Adding", "Added", "a connector"], "scient-accounts"),
  t3_connector_control: tool(["Change", "Changing", "Changed", "a connector"], "scient-accounts"),
  t3_connector_copy: tool(
    ["Copy", "Copying", "Copied", "a connector to change"],
    "scient-accounts",
  ),
  t3_connector_check: tool(["Check", "Checking", "Checked", "a connector"], "scient-accounts"),
  t3_connector_save: tool(["Save", "Saving", "Saved", "a connector"], "scient-accounts"),
  t3_paper_get: tool(["Get", "Getting", "Got", "a paper's PDF"], "scient-accounts"),
  t3_papers_queue: tool(["Queue", "Queueing", "Queued", "papers to fetch"], "scient-accounts"),
  t3_papers_status: tool(["Check", "Checking", "Checked", "queued papers"], "scient-accounts"),
  // SCIENT-FORK:END
  whatsapp_status: tool(["Check", "Checking", "Checked", "WhatsApp"], "scient-whatsapp"),
  whatsapp_chats: tool(["List", "Listing", "Listed", "WhatsApp chats"], "scient-whatsapp"),
  whatsapp_messages: tool(["Read", "Reading", "Read", "WhatsApp messages"], "scient-whatsapp"),
  whatsapp_search: tool(
    ["Search", "Searching", "Searched", "WhatsApp messages"],
    "scient-whatsapp",
  ),
  whatsapp_contacts: tool(
    ["Look up", "Looking up", "Looked up", "WhatsApp contacts"],
    "scient-whatsapp",
  ),
  whatsapp_group: tool(["Read", "Reading", "Read", "a WhatsApp group"], "scient-whatsapp"),
  whatsapp_connection: tool(
    ["Manage", "Managing", "Managed", "WhatsApp connections"],
    "scient-whatsapp",
  ),
  whatsapp_pin: tool(["Pin", "Pinning", "Pinned", "a WhatsApp message"], "scient-whatsapp"),
  whatsapp_send: tool(["Send", "Sending", "Sent", "a WhatsApp message"], "scient-whatsapp"),
  preview_network: {
    displayName: "Read the preview page's requests",
    labels: ["Read", "Reading", "Read", "the preview page's requests"],
    icon: "browser",
    summaryAction: "browser",
  },
  t3_skills_list: tool(["Check", "Checking", "Checked", "available skills"], "scient-skills"),
  // A completed load reads "Used Latex Authoring", the wording skill loads already use.
  t3_skill_load: tool(["Load", "Loading", "Used", "a skill"], "scient-skills"),
  t3_skill_read_resource: tool(["Read", "Reading", "Read", "a skill file"], "scient-skills"),
  t3_skill_save: tool(["Save", "Saving", "Saved", "a skill"], "scient-skills"),
  t3_skill_read: tool(["Read", "Reading", "Read", "a skill to improve it"], "scient-skills"),
  t3_sources_list: tool(["List", "Listing", "Listed", "sources"], "scient-sources"),
  t3_sources_get: tool(["Read", "Reading", "Read", "a source"], "scient-sources"),
  t3_sources_add: tool(["Add", "Adding", "Added", "a source"], "scient-sources"),
  t3_sources_update: tool(["Update", "Updating", "Updated", "a source"], "scient-sources"),
  t3_sources_note_update: tool(
    ["Update", "Updating", "Updated", "a source note"],
    "scient-sources",
  ),
  t3_sources_remove: tool(["Remove", "Removing", "Removed", "a source"], "scient-sources"),
  t3_sources_restore: tool(["Restore", "Restoring", "Restored", "a source"], "scient-sources"),
  t3_sources_revert: tool(
    ["Revert", "Reverting", "Reverted", "a source to an earlier version"],
    "scient-sources",
  ),
  t3_sources_check: tool(
    ["Check", "Checking", "Checked", "a source's identifier"],
    "scient-sources",
  ),
  t3_sources_attach_pdf: tool(
    ["Attach", "Attaching", "Attached", "a PDF to a source"],
    "scient-sources",
  ),
  t3_sources_detach_pdf: tool(
    ["Detach", "Detaching", "Detached", "a PDF from a source"],
    "scient-sources",
  ),
  t3_sources_bibliography: tool(
    ["Update", "Updating", "Updated", "the bibliography files"],
    "scient-sources",
  ),
  t3_sources_cite: tool(["Prepare", "Preparing", "Prepared", "a citation"], "scient-sources"),
  t3_sources_search: tool(["Search", "Searching", "Searched", "source text"], "scient-sources"),
  t3_sources_read_text: tool(["Read", "Reading", "Read", "a source's text"], "scient-sources"),
  t3_sources_quote_check: tool(["Check", "Checking", "Checked", "quotes"], "scient-sources"),
  t3_sources_save_page: tool(
    ["Save", "Saving", "Saved", "a page to the Library"],
    "scient-sources",
  ),
  t3_sources_import_file: tool(
    ["Import", "Importing", "Imported", "a reference file"],
    "scient-sources",
  ),
  t3_sources_export: tool(["Export", "Exporting", "Exported", "sources"], "scient-sources"),
  t3_sources_zotero_browse: tool(["Browse", "Browsing", "Browsed", "Zotero"], "scient-sources"),
  t3_sources_zotero_import: tool(
    ["Import", "Importing", "Imported", "from Zotero"],
    "scient-sources",
  ),
  t3_sources_zotero_refresh: tool(
    ["Refresh", "Refreshing", "Refreshed", "sources from Zotero"],
    "scient-sources",
  ),
  t3_sources_zotero_send: tool(["Send", "Sending", "Sent", "sources to Zotero"], "scient-sources"),
  t3_sources_collections: tool(["Read", "Reading", "Read", "collections"], "scient-sources"),
  t3_sources_organize: tool(["Organize", "Organizing", "Organized", "sources"], "scient-sources"),
  t3_sources_bulk_update: tool(
    ["Update", "Updating", "Updated", "several sources"],
    "scient-sources",
  ),
  t3_sources_systematic_reviews: tool(
    ["Read", "Reading", "Read", "systematic reviews"],
    "scient-sources",
  ),
  t3_sources_systematic_review_update: tool(
    ["Update", "Updating", "Updated", "a systematic review"],
    "scient-sources",
  ),
  t3_references_check: tool(["Check", "Checking", "Checked", "references"], "scient-sources"),
  t3_references_resolve: tool(
    ["Resolve", "Resolving", "Resolved", "reference findings"],
    "scient-sources",
  ),
  t3_annotations_read: tool(["Read", "Reading", "Read", "PDF annotations"], "scient-sources"),
  t3_annotations_add: tool(["Add", "Adding", "Added", "a PDF annotation"], "scient-sources"),
  t3_annotations_update: tool(
    ["Update", "Updating", "Updated", "a PDF annotation"],
    "scient-sources",
  ),
  t3_annotations_remove: tool(
    ["Remove", "Removing", "Removed", "a PDF annotation"],
    "scient-sources",
  ),
  t3_annotations_restore: tool(
    ["Restore", "Restoring", "Restored", "a PDF annotation"],
    "scient-sources",
  ),
  t3_pdf_build: tool(["Build", "Building", "Built", "a PDF"], "scient-documents"),
  t3_latex_build: tool(["Build", "Building", "Built", "a LaTeX document"], "scient-documents"),
  t3_document_export: tool(["Export", "Exporting", "Exported", "a document"], "scient-documents"),
  t3_document_runtime: tool(
    ["Find", "Finding", "Found", "the Document Lab runtime"],
    "scient-documents",
  ),
  t3_docx_tracked_replace: tool(
    ["Edit", "Editing", "Edited", "a Word copy with a tracked change"],
    "scient-documents",
  ),
  t3_overleaf_status: tool(["Check", "Checking", "Checked", "Overleaf links"], "scient-overleaf"),
  t3_overleaf_preview: tool(
    ["Preview", "Previewing", "Previewed", "an Overleaf sync"],
    "scient-overleaf",
  ),
  t3_overleaf_connect: tool(
    ["Link", "Linking", "Linked", "a folder to Overleaf"],
    "scient-overleaf",
  ),
  t3_overleaf_sync: tool(["Sync", "Syncing", "Synced", "with Overleaf"], "scient-overleaf"),
  t3_overleaf_kept_copies: tool(
    ["Manage", "Managing", "Managed", "kept Overleaf copies"],
    "scient-overleaf",
  ),
  t3_overleaf_undo: tool(["Undo", "Undoing", "Undid", "an Overleaf send"], "scient-overleaf"),
  t3_overleaf_manage: tool(
    ["Manage", "Managing", "Managed", "an Overleaf link"],
    "scient-overleaf",
  ),
  t3_overleaf_token: tool(
    ["Manage", "Managing", "Managed", "the Overleaf token"],
    "scient-overleaf",
  ),
  t3_custom_models: tool(["List", "Listing", "Listed", "custom models"], "scient-custom-models"),
  t3_custom_models_manage: tool(
    ["Change", "Changing", "Changed", "custom models"],
    "scient-custom-models",
  ),
  t3_thread_sections_list: tool(
    ["List", "Listing", "Listed", "sidebar sections"],
    "environment-read",
  ),
  t3_thread_sections_manage: tool(
    ["Change", "Changing", "Changed", "sidebar sections"],
    "environment-update",
  ),
  t3_thread_sections_move: tool(
    ["Move", "Moving", "Moved", "threads to a section"],
    "thread-organize",
  ),
  t3_compute_run: tool(["Run", "Running", "Ran", "code"], "scient-compute"),
  t3_compute_run_file: tool(["Run", "Running", "Ran", "a project file"], "scient-compute"),
  t3_compute_save: tool(
    ["Save", "Saving", "Saved", "Compute work as a project file"],
    "scient-compute",
  ),
  t3_notebook_read: tool(["Read", "Reading", "Read", "a notebook"], "scient-compute"),
  t3_notebook_edit: tool(["Edit", "Editing", "Edited", "a notebook"], "scient-compute"),
  t3_notebook_run: tool(["Run", "Running", "Ran", "notebook cells"], "scient-compute"),
  t3_notebook_stop: tool(["Stop", "Stopping", "Stopped", "a notebook run"], "scient-compute"),
  t3_compute_output: tool(["Read", "Reading", "Read", "run output"], "scient-compute"),
  t3_results_run: tool(["Run", "Running", "Ran", "a script for results"], "scient-compute"),
  t3_results_list: tool(["List", "Listing", "Listed", "linked results"], "scient-compute"),
  t3_results_compare: tool(
    ["Compare", "Comparing", "Compared", "result revisions"],
    "scient-compute",
  ),
  t3_results_export: tool(
    ["Export", "Exporting", "Exported", "a result package"],
    "scient-compute",
  ),
  t3_results_verify: tool(
    ["Verify", "Verifying", "Verified", "a result package"],
    "scient-compute",
  ),
  t3_data_profile: tool(["Profile", "Profiling", "Profiled", "a dataset"], "scient-compute"),
  t3_data_preview_view: tool(
    ["Preview", "Previewing", "Previewed", "a data view"],
    "scient-compute",
  ),
  t3_data_save_view: tool(["Save", "Saving", "Saved", "a data view"], "scient-compute"),
  t3_data_materialize_view: tool(
    ["Export", "Exporting", "Exported", "a data view"],
    "scient-compute",
  ),
  t3_results_markdown: tool(["Link", "Linking", "Linked", "a result"], "scient-compute"),
  t3_results_check: tool(["Check", "Checking", "Checked", "linked results"], "scient-compute"),
  t3_compute_sessions: tool(["List", "Listing", "Listed", "compute sessions"], "scient-compute"),
  t3_transcription_engines: tool(
    ["List", "Listing", "Listed", "transcription engines"],
    "scient-transcription",
  ),
  t3_transcription_start: tool(
    ["Start", "Starting", "Started", "a transcription"],
    "scient-transcription",
  ),
  t3_transcription_status: tool(
    ["Check", "Checking", "Checked", "a transcription"],
    "scient-transcription",
  ),
  t3_transcription_cancel: tool(
    ["Cancel", "Canceling", "Canceled", "a transcription"],
    "scient-transcription",
  ),
  t3_transcription_list: tool(
    ["List", "Listing", "Listed", "transcriptions"],
    "scient-transcription",
  ),
  t3_podcast_create: tool(["Create", "Creating", "Created", "a podcast"], "scient-podcasts"),
  t3_podcast_list: tool(["List", "Listing", "Listed", "podcasts"], "scient-podcasts"),
  t3_podcast_read: tool(["Read", "Reading", "Read", "a podcast"], "scient-podcasts"),
  t3_podcast_edit: tool(["Edit", "Editing", "Edited", "a podcast script"], "scient-podcasts"),
  t3_podcast_start: tool(["Start", "Starting", "Started", "podcast narration"], "scient-podcasts"),
  t3_podcast_cancel: tool(["Stop", "Stopping", "Stopped", "podcast narration"], "scient-podcasts"),
  t3_podcast_status: tool(["Check", "Checking", "Checked", "podcast narration"], "scient-podcasts"),
  t3_compute_variables: tool(["Read", "Reading", "Read", "session variables"], "scient-compute"),
  t3_compute_control: tool(["Control", "Controlling", "Controlled", "a session"], "scient-compute"),
  t3_compute_setup: tool(["Set up", "Setting up", "Set up", "Scientific Python"], "scient-compute"),
  t3_compute_inventory: tool(
    ["Check", "Checking", "Checked", "compute runtimes"],
    "scient-compute",
  ),
  t3_handoff_summary_read: tool(
    ["Read", "Reading", "Read", "a saved handoff summary"],
    "thread-read",
  ),
  t3_project_inbox: tool(["Set up", "Setting up", "Set up", "a project Inbox"], "project-update"),
  // T3's deferred-tool loader, which Scient's server also lists.
  tool_search: tool(["Load", "Loading", "Loaded", "more tools"], "capabilities"),
  tool_call: tool(["Run", "Running", "Ran", "an MCP tool"], "capabilities"),
} satisfies Record<string, T3McpToolDefinition>;

/** A skill's reader-facing name from a skill tool's input: `latex-authoring` → `Latex Authoring`. */
export function scientSkillDisplayName(input: Record<string, unknown> | null): string | null {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const releaseKey = typeof input?.releaseKey === "string" ? input.releaseKey.trim() : "";
  const displayName = (name || releaseKey.split("@")[0]?.split(".").at(-1))
    ?.split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return displayName || null;
}
