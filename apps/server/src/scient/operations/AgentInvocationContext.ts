import type { OperationCapability } from "@scientfactory/operations";
import type { SkillRelease } from "@scientfactory/scient-skills";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";

export type { OperationCapability } from "@scientfactory/operations";

import type { SkillDiscovery } from "../../telemetry/SkillDiscovery.ts";
import type { ResolvedThreadWorkspaceBinding } from "../projectScope/WorkspaceBinding.ts";

export interface AgentSkillDescriptor {
  readonly releaseKey: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly origin: string;
  readonly activationScope: "project" | "user";
  readonly invocationPolicy: "automatic" | "explicit";
}

export type AgentSkillCatalogStatus = "pending" | "complete" | "incomplete";

export interface AgentSkillScope {
  readonly discovery?: SkillDiscovery;
  readonly releases: ReadonlyMap<string, SkillRelease>;
  readonly skills: ReadonlyArray<AgentSkillDescriptor>;
  /** Lowercased skill names explicitly turned off for this turn's scope. */
  readonly disabledSkillNames?: ReadonlySet<string>;
  /** Discovery freshness only; exact releases and skills above remain the authority. */
  readonly catalog?: {
    readonly status: AgentSkillCatalogStatus;
    readonly digest?: string;
  };
}

/** Host-authenticated admission context, never decoded from a tool argument. */
export interface AgentInvocationScope {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  /**
   * Who owns the browser tabs this caller opens, when that outlives `providerSessionId`.
   * A thread's agent keeps its tabs when its credential is reissued.
   */
  readonly browserOwner?: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly capabilities: ReadonlySet<OperationCapability>;
  readonly skillScope?: AgentSkillScope;
  readonly issuedAt: number;
  /** Captured once for a workspace operation, reused at publication checks. */
  readonly workspace?: ResolvedThreadWorkspaceBinding;
}

export class AgentInvocationContext extends Context.Service<
  AgentInvocationContext,
  AgentInvocationScope
>()("t3/scient/operations/AgentInvocationContext") {}
