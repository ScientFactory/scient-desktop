import {
  isExtensionIconDataUri,
  type ExtensionIconDataUri,
} from "@t3tools/contracts/scient/extensions";
import { normalizeBrandIconName } from "./BrandIconNames.ts";
import aliases from "./brandIcons/aliases.json" with { type: "json" };
import icons from "./brandIcons/brandIcons.json" with { type: "json" };
import curated from "./discover/curatedIcons.json" with { type: "json" };

const images: Readonly<Record<string, string>> = { ...curated, ...icons };
const names = new Map(Object.entries(aliases));

function lookup(alias: string): ExtensionIconDataUri | undefined {
  const key = names.get(alias);
  const icon = key === undefined ? undefined : images[key];
  return isExtensionIconDataUri(icon) ? icon : undefined;
}

export function resolveBrandIcon(name: string): ExtensionIconDataUri | undefined {
  return lookup(normalizeBrandIconName(name));
}

export function resolveCodexPluginIcon(remoteId: string): ExtensionIconDataUri | undefined {
  return lookup("codex:" + remoteId);
}
