import type { ScientPluginSummary } from "@t3tools/contracts/scient/extensions";
import { PlugIcon, type LucideIcon } from "lucide-react";
import compute from "./icons/compute.svg";
import devices from "./icons/devices.svg";
import documents from "./icons/documents.svg";
import library from "./icons/library.svg";
// https://cdn.overleaf.com/favicon.svg with the white backing extended to the tile edges.
import overleaf from "./icons/overleaf.svg";
import pullRequests from "./icons/pull-requests.svg";

const artwork = {
  "scient.sources": library,
  "scient.documents": documents,
  "scient.compute": compute,
  "scient.overleaf": overleaf,
  "scient.browser-devices": devices,
  "scient.pull-requests": pullRequests,
};

export type ExtensionGlyph = LucideIcon | keyof typeof artwork;

function hasArtwork(id: string): id is keyof typeof artwork {
  return Object.hasOwn(artwork, id);
}

export function pluginGlyph({
  origin,
  pluginId,
}: Pick<ScientPluginSummary, "pluginId" | "origin">): ExtensionGlyph | undefined {
  if (origin !== "built-in") return undefined;
  return hasArtwork(pluginId) ? pluginId : PlugIcon;
}

export function builtInArtwork(id: keyof typeof artwork) {
  return artwork[id];
}
