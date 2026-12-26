import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-react";
import { providerClients } from "@t3tools/client-runtime/scient-provider-clients";
import { createElement, type SVGProps } from "react";

import { ACPRegistryIcon, type Icon } from "../Icons";
import { ProviderPackageIcon } from "../chat/ProviderPackageIcon";
import { PROVIDER_ICON_BY_PROVIDER } from "../chat/providerIconUtils";

/** Presentation metadata for Scient onboarding. */
export interface DriverOption {
  readonly value: ProviderDriverKind;
  readonly label: string;
  readonly icon: Icon;
  readonly vendorLabel?: string;
  readonly accountLabel?: string;
  readonly searchAliases?: ReadonlyArray<string>;
}

/** The provider client definitions this web build supports: upstream's shared registry plus Scient's. */
export { providerClients };

const metadataByDriver: Readonly<
  Record<string, Omit<Partial<DriverOption>, "value" | "label" | "icon">>
> = {
  codex: {
    vendorLabel: "OpenAI",
    accountLabel: msg("ChatGPT subscription"),
    searchAliases: ["openai", "chatgpt", "gpt"],
  },
  claudeAgent: {
    vendorLabel: "Anthropic",
    accountLabel: msg("Claude subscription"),
    searchAliases: ["anthropic"],
  },
  // SCIENT-FORK: people still look for the old name.
  cursor: { searchAliases: ["cursor"] },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- company name
  droid: { vendorLabel: "Factory", searchAliases: ["factory"] },
  antigravity: {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- company name
    vendorLabel: "Google",
    accountLabel: msg("Gemini subscription"),
    searchAliases: ["google", "gemini"],
  },
};

export const DRIVER_OPTIONS: readonly DriverOption[] = providerClients.definitions.map(
  (definition) => {
    const metadata = metadataByDriver[String(definition.driverKind)];
    const packageIcon = definition.icon;
    const icon =
      PROVIDER_ICON_BY_PROVIDER[definition.driverKind] ??
      (definition.driverKind === "acpRegistry" ? ACPRegistryIcon : undefined) ??
      (packageIcon
        ? (props: SVGProps<SVGSVGElement>) =>
            createElement(ProviderPackageIcon, { icon: packageIcon, ...props })
        : undefined);
    if (!icon) {
      throw new Error(`Provider '${definition.driverKind}' has no client icon.`);
    }
    return {
      value: definition.driverKind,
      label: definition.label,
      icon,
      ...metadata,
    };
  },
);

/** Whether a provider search query matches its name, company, or aliases. */
export function driverOptionMatchesQuery(definition: DriverOption, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (normalized.length === 0) return true;
  return [definition.label, definition.vendorLabel ?? "", ...(definition.searchAliases ?? [])].some(
    (term) => term.toLocaleLowerCase().includes(normalized),
  );
}
