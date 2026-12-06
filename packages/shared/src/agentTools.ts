import type { ServerSettings, ThreadToolOverrides } from "@t3tools/contracts";
// SCIENT-FORK:START — native-skill eligibility helpers shared by server and composer.
import {
  isProviderWorkspaceSnapshotPending,
  type ServerProvider,
  type ServerProviderSkill,
} from "@t3tools/contracts";
// SCIENT-FORK:END

import { mergeProjectDisabledSkills } from "./projectSettings.ts";

// SCIENT-FORK:START — shared native-skill eligibility for both server turn scope and composer dedupe.
function isGlobalNativeProviderSkill(skill: Pick<ServerProviderSkill, "scope">): boolean {
  const normalizedScope = skill.scope?.trim().toLowerCase();
  return (
    normalizedScope !== "repo" &&
    normalizedScope !== "repository" &&
    normalizedScope !== "project" &&
    normalizedScope !== "workspace" &&
    normalizedScope !== "local"
  );
}

/**
 * Native provider skills proven for `(provider, cwd)` for Scient dedupe:
 * complete workspace snapshot -> snapshot skills; pending or absent -> global-scope skills only.
 */
function resolveProvenNativeProviderSkillsForCwd(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
): ReadonlyArray<ServerProviderSkill> {
  if (!provider) return [];
  const snapshot = cwd
    ? provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd)
    : undefined;
  if (snapshot !== undefined && !isProviderWorkspaceSnapshotPending(snapshot)) {
    return snapshot.skills;
  }
  return provider.skills.filter(isGlobalNativeProviderSkill);
}

/** Enabled native skill names proven for `(provider, cwd)`; disabled native entries never occupy names. */
export function enabledNativeProviderSkillNamesForCwd(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
): ReadonlyArray<string> {
  return resolveProvenNativeProviderSkillsForCwd(provider, cwd)
    .filter((skill) => skill.enabled)
    .map((skill) => skill.name);
}
// SCIENT-FORK:END

type EffectiveTools = Pick<ServerSettings, "disabledSkills" | "mcpServers">;
type OverrideKind = keyof ThreadToolOverrides;

export function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const lowered = name.toLowerCase();
  return disabledSkills.some((entry) => entry.toLowerCase() === lowered);
}

function switchesEqual(
  left: Readonly<Record<string, boolean>> | undefined,
  right: Readonly<Record<string, boolean>> | undefined,
): boolean {
  const entries = Object.entries(left ?? {});
  const other = right ?? {};
  return (
    entries.length === Object.keys(other).length &&
    entries.every(([name, on]) => Object.hasOwn(other, name) && other[name] === on)
  );
}

/** Equal overrides whatever their key order; absent and empty read alike. */
export function threadToolOverridesEqual(
  left: ThreadToolOverrides | undefined,
  right: ThreadToolOverrides | undefined,
): boolean {
  return (
    switchesEqual(left?.mcpServers, right?.mcpServers) && switchesEqual(left?.skills, right?.skills)
  );
}

/**
 * Settings' tools with a thread's overrides applied: the thread wins. A server
 * the settings don't define is skipped; skill names match ignoring case.
 */
export function applyThreadToolOverrides<Tools extends EffectiveTools>(
  effective: Tools,
  overrides: ThreadToolOverrides | undefined,
): Tools {
  const servers = overrides?.mcpServers ?? {};
  const skills = overrides?.skills ?? {};
  if (Object.keys(servers).length === 0 && Object.keys(skills).length === 0) return effective;
  const mcpServers = Object.fromEntries(
    Object.entries(effective.mcpServers).map(([name, server]) => [
      name,
      Object.hasOwn(servers, name) ? { ...server, enabled: servers[name]! } : server,
    ]),
  ) as Tools["mcpServers"];
  const disabledSkills = mergeProjectDisabledSkills(
    effective.disabledSkills,
    Object.fromEntries(Object.entries(skills).map(([name, on]) => [name, !on])),
  );
  return { ...effective, mcpServers, disabledSkills };
}

/**
 * A thread's overrides with one switch set. A switch that matches what
 * settings give is dropped, so the thread follows settings again.
 */
export function withThreadToolOverride(
  overrides: ThreadToolOverrides | undefined,
  kind: OverrideKind,
  name: string,
  on: boolean,
  settingsEnabled: boolean,
): ThreadToolOverrides {
  // Skill names match ignoring case, so a reset clears every spelling of one.
  const same = (key: string) =>
    kind === "skills" ? key.toLowerCase() === name.toLowerCase() : key === name;
  const rest = Object.fromEntries(
    Object.entries(overrides?.[kind] ?? {}).filter(([key]) => !same(key)),
  );
  const switches = on === settingsEnabled ? rest : { ...rest, [name]: on };
  const { [kind]: _kind, ...others } = overrides ?? {};
  return Object.keys(switches).length === 0 ? others : { ...others, [kind]: switches };
}
