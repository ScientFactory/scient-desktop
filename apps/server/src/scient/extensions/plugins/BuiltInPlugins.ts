/**
 * Existing Scient features described as built-in plugins for the Extensions
 * library. These entries are read-only descriptions: each feature keeps its
 * own settings and grants, so no parallel plugin switch exists. Their tools and
 * skills come from the live catalogs (BuiltInPluginContents.ts).
 */
import type { ScientPluginSummary } from "@t3tools/contracts/scient/extensions";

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
    components: [{ type: "panel", name: "Library" }],
  }),
  builtIn({
    pluginId: "scient.documents",
    displayName: "Documents",
    description: "Build validated PDFs from HTML, LaTeX and Markdown project documents.",
    components: [],
    settingsPath: "/settings/documents",
  }),
  builtIn({
    pluginId: "scient.overleaf",
    displayName: "Overleaf",
    description: "Link project folders to Overleaf projects and sync them both ways on request.",
    components: [],
  }),
  builtIn({
    pluginId: "scient.compute",
    displayName: "Compute",
    description: "Run Python, R, Julia, SQL and MATLAB in sessions shared with the user.",
    components: [],
    settingsPath: "/settings/scientific-computing",
  }),
  builtIn({
    pluginId: "scient.browser-devices",
    displayName: "Browser and devices",
    description: "Shared browser automation and iOS Simulator or Android Emulator control.",
    components: [
      { type: "panel", name: "Browser" },
      { type: "panel", name: "Device" },
    ],
    settingsPath: "/settings/integrations",
  }),
  builtIn({
    pluginId: "scient.pull-requests",
    displayName: "Pull requests",
    description: "Link, watch and guide pull requests opened from Scient threads.",
    components: [],
    settingsPath: "/settings/source-control",
  }),
];

/** Bundles may not reuse Scient's namespace, so a bundle cannot impersonate a built-in. */
export const isReservedScientPluginId = (pluginId: string): boolean =>
  pluginId === "scient" || pluginId.startsWith("scient.");
