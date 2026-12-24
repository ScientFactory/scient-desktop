import { isProviderWorkspaceSnapshotPending, type ServerProvider } from "@t3tools/contracts/server";

const WORKSPACE_SCOPES: Record<string, true> = {
  repo: true,
  repository: true,
  project: true,
  workspace: true,
  local: true,
};

/**
 * Enabled provider-native skill names proven for this workspace: the complete workspace snapshot's,
 * or only global ones while it is pending or absent. A same-named Scient skill steps aside for
 * these. The server's turn scope and the composer share this rule, so both offer the same skills.
 */
export function enabledNativeSkillNamesForCwd(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
): ReadonlyArray<string> {
  if (!provider) return [];
  const snapshot = cwd
    ? provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd)
    : undefined;
  const skills =
    snapshot !== undefined && !isProviderWorkspaceSnapshotPending(snapshot)
      ? snapshot.skills
      : provider.skills.filter(
          (skill) => !WORKSPACE_SCOPES[skill.scope?.trim().toLowerCase() ?? ""],
        );
  return skills.filter((skill) => skill.enabled).map((skill) => skill.name);
}
