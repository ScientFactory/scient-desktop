import { compareProviderDriverKinds } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-react";
import { providerClients } from "@t3tools/client-runtime/scient-provider-clients";
import type { ProviderClientDefinition as CoreProviderClientDefinition } from "@t3tools/provider-core/client";
import type * as Schema from "effect/Schema";
import { createElement, type SVGProps } from "react";

import { ACPRegistryIcon, type Icon } from "../Icons";
import { ProviderPackageIcon } from "../chat/ProviderPackageIcon";
import { PROVIDER_ICON_BY_PROVIDER } from "../chat/providerIconUtils";

type ProviderSettingsSchema = {
  readonly fields: Readonly<Record<string, Schema.Top>>;
} & Schema.Top;

/** One dedicated credential row rendered inside the instance's environment section. */
export interface ProviderEnvironmentFieldDefinition {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly placeholder?: string;
  readonly sensitive?: boolean;
}

/** React-facing metadata retained for Scient onboarding and provider settings. */
export interface DriverOption {
  readonly value: ProviderDriverKind;
  readonly label: string;
  readonly icon: Icon;
  /** The schema and generic fields owned by the provider package. */
  readonly clientDefinition: CoreProviderClientDefinition;
  readonly settingsSchema: ProviderSettingsSchema;
  readonly supportsCustomModels?: boolean;
  readonly environmentFields?: readonly ProviderEnvironmentFieldDefinition[];
  readonly hasDefaultInstance?: boolean;
  readonly badgeLabel?: string;
  readonly vendorLabel?: string;
  readonly accountLabel?: string;
  readonly searchAliases?: ReadonlyArray<string>;
}

/** The provider client definitions this web build supports: upstream's shared registry plus Scient's. */
export { providerClients };

const metadataByDriver: Readonly<
  Record<
    string,
    Omit<Partial<DriverOption>, "value" | "label" | "clientDefinition" | "settingsSchema" | "icon">
  >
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
  droid: { vendorLabel: "Factory", searchAliases: ["factory"], supportsCustomModels: false },
  antigravity: {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- company name
    vendorLabel: "Google",
    accountLabel: msg("Gemini subscription"),
    searchAliases: ["google", "gemini"],
    supportsCustomModels: false,
  },
  pi: { supportsCustomModels: false },
  omp: { supportsCustomModels: false },
  scient: { supportsCustomModels: false },
  acpRegistry: { hasDefaultInstance: false, supportsCustomModels: false },
  muse: { badgeLabel: msg("Beta") },
};

const providerOptionsUnordered: readonly DriverOption[] = providerClients.definitions.map(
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
      clientDefinition: definition,
      settingsSchema: definition.settingsSchema,
      ...(definition.environmentFields ? { environmentFields: definition.environmentFields } : {}),
      ...(definition.hasDefaultInstance === undefined
        ? {}
        : { hasDefaultInstance: definition.hasDefaultInstance }),
      ...metadata,
    };
  },
);

const PROVIDER_CLIENT_DEFINITIONS = providerOptionsUnordered.toSorted((left, right) =>
  compareProviderDriverKinds(left.value, right.value),
);

const PROVIDER_CLIENT_DEFINITION_BY_VALUE: Partial<Record<ProviderDriverKind, DriverOption>> =
  Object.fromEntries(
    PROVIDER_CLIENT_DEFINITIONS.map((definition) => [definition.value, definition]),
  );

export const DRIVER_OPTIONS = PROVIDER_CLIENT_DEFINITIONS;

/** Whether a provider search query matches its name, company, or aliases. */
export function driverOptionMatchesQuery(definition: DriverOption, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (normalized.length === 0) return true;
  return [definition.label, definition.vendorLabel ?? "", ...(definition.searchAliases ?? [])].some(
    (term) => term.toLocaleLowerCase().includes(normalized),
  );
}

/** Look up the presentation metadata for a driver's settings or onboarding row. */
export function getDriverOption(driver: ProviderDriverKind | undefined): DriverOption | undefined {
  if (driver === undefined) return undefined;
  return PROVIDER_CLIENT_DEFINITION_BY_VALUE[driver];
}
