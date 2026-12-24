/**
 * Existing Scient features described as built-in plugins for the Extensions
 * library. These entries are read-only descriptions: each feature keeps its
 * own settings and grants, so no parallel plugin switch exists. Tool names
 * mirror apps/server/src/mcp/toolkits/<family>/tools.ts.
 */
import type { ExtensionComponent, ScientPluginSummary } from "@t3tools/contracts/scient/extensions";

const tools = (capability: string, names: ReadonlyArray<string>): ExtensionComponent => ({
  type: "mcp-tools",
  name: capability,
  detail: names.join(", "),
});

const builtIn = (
  plugin: Pick<ScientPluginSummary, "pluginId" | "displayName" | "description" | "components"> & {
    readonly settingsPath?: string;
  },
): ScientPluginSummary => ({
  ...plugin,
  version: "built-in",
  publisher: "Scient",
  origin: "built-in",
  enabled: true,
  canSetEnabled: false,
  canRemove: false,
  connectorIds: [],
});

// Pair new IDs with artwork in the web client’s extensions/builtInPluginIcons.ts.
export const BUILT_IN_SCIENT_PLUGINS: ReadonlyArray<ScientPluginSummary> = [
  builtIn({
    pluginId: "scient.sources",
    displayName: "Library",
    description: "Project reference library that agents can read and, when asked, update.",
    components: [
      tools("sources:read", [
        "scient_annotations_read",
        "scient_sources_list",
        "scient_sources_get",
        "scient_sources_collections",
        "scient_sources_systematic_reviews",
        "scient_sources_search",
        "scient_sources_read_text",
        "scient_sources_quote_check",
        "scient_sources_zotero_browse",
      ]),
      tools("sources:write", [
        "scient_annotations_add",
        "scient_annotations_update",
        "scient_annotations_remove",
        "scient_annotations_restore",
        "scient_sources_add",
        "scient_sources_update",
        "scient_sources_note_update",
        "scient_sources_remove",
        "scient_sources_restore",
        "scient_sources_revert",
        "scient_sources_check",
        "scient_sources_attach_pdf",
        "scient_sources_detach_pdf",
        "scient_sources_save_page",
        "scient_sources_organize",
        "scient_sources_bulk_update",
        "scient_sources_systematic_review_update",
        "scient_sources_bibliography",
        "scient_sources_cite",
        "scient_sources_import_file",
        "scient_sources_export",
        "scient_sources_zotero_import",
        "scient_sources_zotero_refresh",
        "scient_sources_zotero_send",
      ]),
      tools("sources:read", ["scient_references_check"]),
      tools("sources:write", ["scient_references_resolve"]),
      { type: "skill", name: "references" },
      { type: "panel", name: "Library" },
      { type: "skill", name: "systematic-review" },
      { type: "skill", name: "compare-sources" },
    ],
  }),
  builtIn({
    pluginId: "scient.documents",
    displayName: "Documents",
    description: "Build validated PDFs from HTML, LaTeX and Markdown project documents.",
    components: [
      tools("documents:build", [
        "scient_pdf_build",
        "scient_latex_build",
        "scient_document_export",
      ]),
    ],
    settingsPath: "/settings/documents",
  }),
  builtIn({
    pluginId: "scient.overleaf",
    displayName: "Overleaf",
    description: "Link project folders to Overleaf projects and sync them both ways on request.",
    components: [
      tools("documents:build", [
        "scient_overleaf_status",
        "scient_overleaf_preview",
        "scient_overleaf_connect",
        "scient_overleaf_sync",
        "scient_overleaf_kept_copies",
        "scient_overleaf_undo",
        "scient_overleaf_manage",
        "scient_overleaf_token",
      ]),
      { type: "skill", name: "overleaf-sync" },
    ],
  }),
  builtIn({
    pluginId: "scient.compute",
    displayName: "Compute",
    description: "Run Python, R, Julia, SQL and MATLAB in sessions shared with the user.",
    components: [
      tools("compute", [
        "scient_compute_run",
        "scient_compute_run_file",
        "scient_compute_save",
        "scient_compute_output",
        "scient_compute_sessions",
        "scient_compute_variables",
        "scient_compute_control",
        "scient_compute_setup",
        "scient_compute_inventory",
        "scient_notebook_read",
        "scient_notebook_edit",
        "scient_notebook_run",
        "scient_notebook_stop",
        "scient_results_run",
        "scient_results_list",
        "scient_results_compare",
        "scient_results_markdown",
        "scient_results_check",
      ]),
    ],
    settingsPath: "/settings/scientific-computing",
  }),
  builtIn({
    pluginId: "scient.browser-devices",
    displayName: "Browser and devices",
    description: "Shared browser automation and iOS Simulator or Android Emulator control.",
    components: [
      tools("preview", [
        "preview_status",
        "preview_open",
        "preview_navigate",
        "preview_snapshot",
        "preview_act",
        "preview_evaluate",
        "preview_wait_for",
        "preview_resize",
        "preview_set_appearance",
        "preview_dialog",
        "preview_recording_start",
        "preview_recording_stop",
        "scient_preview_list",
        "scient_preview_close",
      ]),
      tools("device", ["device_list", "device_open", "device_close", "device_screenshot"]),
      { type: "panel", name: "Browser" },
      { type: "panel", name: "Device" },
    ],
    settingsPath: "/settings/integrations",
  }),
  builtIn({
    pluginId: "scient.pull-requests",
    displayName: "Pull requests",
    description: "Link, watch and guide pull requests opened from Scient threads.",
    components: [
      tools("pull-requests", [
        "link_pull_request",
        "unlink_pull_request",
        "list_thread_pull_requests",
        "watch_pull_request",
        "unwatch_pull_request",
        "watch_workflow_run",
        "unwatch_workflow_run",
        "write_pull_request_guides",
        "read_pull_request_guide",
      ]),
    ],
    settingsPath: "/settings/source-control",
  }),
];

/** Bundles may not reuse Scient's namespace, so a bundle cannot impersonate a built-in. */
export const isReservedScientPluginId = (pluginId: string): boolean =>
  pluginId === "scient" || pluginId.startsWith("scient.");
