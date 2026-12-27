import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import { enabledNativeSkillNamesForCwd } from "@t3tools/shared/scientNativeSkills";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { useEnvironmentQuery } from "~/state/query";

import { mergeEffectiveProviderSkills } from "@t3tools/client-runtime/providerSkills";
import { resolveScientSkillListInput } from "./scientSkillListInput";
import { scientSkillsInventory } from "./scientSkillsState";

const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];

/**
 * The skills a chat's messages present: the active provider's native skills
 * for the working directory, plus the Scient skills active in this context.
 */
export function useEffectiveActiveProviderSkills(input: {
  readonly environmentId: EnvironmentId;
  readonly routeKind: "server" | "draft";
  readonly activeThreadId: ThreadId | null;
  readonly activeProjectId: ProjectId | null;
  readonly selectedProvider: ProviderDriverKind;
  readonly activeProviderStatus: ServerProvider | null;
  readonly gitCwd: string | null | undefined;
  readonly disabledSkills: ReadonlyArray<string>;
}): ReadonlyArray<ServerProvider["skills"][number]> {
  const {
    environmentId,
    routeKind,
    activeThreadId,
    activeProjectId,
    selectedProvider,
    activeProviderStatus,
    gitCwd,
    disabledSkills,
  } = input;
  const scientSkills = useEnvironmentQuery(
    scientSkillsInventory({
      environmentId,
      input: resolveScientSkillListInput({
        routeKind,
        threadId: activeThreadId,
        projectId: activeProjectId,
      }),
    }),
  ).data;
  return mergeEffectiveProviderSkills({
    provider: selectedProvider,
    providerSkills: activeProviderStatus
      ? resolveProviderSkillsForCwd(activeProviderStatus, gitCwd)
      : EMPTY_PROVIDER_SKILLS,
    inventory: scientSkills,
    includeContextualProviderSkills: true,
    disabledSkills,
    nativeSkillNames: enabledNativeSkillNamesForCwd(activeProviderStatus, gitCwd),
  });
}
