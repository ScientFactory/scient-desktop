import {
  skillReleaseKey,
  type SkillInvocationPolicy,
  type SkillRelease,
  type SkillReleaseRef,
} from "@scientfactory/scient-skills";

import type { ScientSkillPolicySnapshot } from "./ScientSkillPolicy.ts";
import type { ScientSkillCatalogView } from "./ScientSkillRegistry.ts";

export interface EffectiveUserSkillPolicy {
  readonly release: SkillRelease;
  readonly active: boolean;
  readonly invocationPolicy: SkillInvocationPolicy;
  readonly defaultActive: boolean;
}

/** The plugin of an Agent Plugins package skill (id `plugin.<plugin>.<folder>`), if it is one. */
export const pluginPackageOf = (release: SkillReleaseRef): string | undefined => {
  const match = /^addon:([^@]+)@/u.exec(release.origin);
  return match?.[1] !== undefined && release.id.startsWith(`plugin.${match[1]}.`)
    ? match[1]
    : undefined;
};

/**
 * A choice survives a Scient app update, an edit to a personal skill and an Agent Plugins package
 * update (a skill turned off stays off). Earlier add-on bundles bind it to the exact release:
 * changed bytes or versions need a fresh activation.
 */
export const preferenceKey = (release: SkillReleaseRef): string => {
  if (release.origin === "scient" || release.origin === "personal")
    return `${release.origin}:${release.id}`;
  const plugin = pluginPackageOf(release);
  return plugin !== undefined
    ? `plugin:${plugin}:${release.id}`
    : `${release.origin}:${skillReleaseKey(release)}`;
};

/**
 * Resolves the single effective personal policy used by management and delivery.
 * Runtime authority remains pinned to the exact release currently present in
 * the reviewed catalog.
 */
export function resolveEffectiveUserSkillPolicies(
  registry: ScientSkillCatalogView,
  snapshot: ScientSkillPolicySnapshot,
): ReadonlyArray<EffectiveUserSkillPolicy> {
  const preferenceByKey = new Map(
    snapshot.userSkills.map(
      (preference) => [preferenceKey(preference.release), preference] as const,
    ),
  );
  return registry.catalog.releases
    .filter((release) => release.supportedScopes.includes("user"))
    .map((release) => {
      const preference = preferenceByKey.get(preferenceKey(release));
      const defaultActive = registry.defaultActive(release);
      return {
        release,
        active: preference?.active ?? defaultActive,
        invocationPolicy: preference?.invocationPolicy ?? release.defaultInvocationPolicy,
        defaultActive,
      };
    });
}
