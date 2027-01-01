/** A native workflow coordinator owned by the live root run also owns its runless
 * member rows. An authoritative resume may transfer the coordinator to a later run,
 * which revokes every row this run tracked for it. */
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { NodeId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import type {
  ProviderEventRouteIdentity,
  ProviderEventRoutingState,
} from "../RunExecutionService.ts";

type SubagentUpdatedEvent = Extract<ProviderAdapterEvent, { readonly type: "subagent.updated" }>;

/** An accepted runless workflow member's own node, exactly as its member row describes it. */
export function isWorkflowMemberNode(
  node: OrchestrationV2ExecutionNode,
  member: OrchestrationV2Subagent | undefined,
  driver: ProviderDriverKind,
): boolean {
  return (
    member !== undefined &&
    driver === member.driver &&
    node.threadId === member.threadId &&
    node.runId === null &&
    node.parentNodeId === member.parentNodeId &&
    node.rootNodeId === member.parentNodeId &&
    node.status === member.status &&
    node.kind === "subagent" &&
    !node.countsForRun &&
    node.providerThreadId === null &&
    node.providerTurnId === null &&
    node.nativeItemRef === null &&
    node.runtimeRequestId === null &&
    node.checkpointScopeId === null
  );
}

/** Runless workflow members belong only to their exact strong native coordinator. */
export function isWorkflowMemberOwnedBy(
  task: OrchestrationV2Subagent,
  coordinator: OrchestrationV2Subagent | undefined,
  driver: ProviderDriverKind,
): boolean {
  return (
    coordinator !== undefined &&
    coordinator.presentation?.kind === "workflow" &&
    coordinator.origin === "provider_native" &&
    coordinator.nativeTaskRef?.driver === coordinator.driver &&
    coordinator.nativeTaskRef.strength === "strong" &&
    task.id !== coordinator.id &&
    task.parentNodeId === coordinator.id &&
    task.presentation?.kind === "workflow_agent" &&
    task.presentation.workflowId === coordinator.id &&
    task.threadId === coordinator.threadId &&
    task.runId === null &&
    task.origin === "provider_native" &&
    task.driver === coordinator.driver &&
    driver === coordinator.driver &&
    task.providerInstanceId === coordinator.providerInstanceId &&
    task.childThreadId === null &&
    task.providerThreadId === null &&
    task.nativeTaskRef === null &&
    (isOrchestrationV2WorkActive(coordinator.status) || !isOrchestrationV2WorkActive(task.status))
  );
}

/** A rich workflow row is a display observation in its exact coordinator child,
 * with a roster-bound conversation rather than a native task control cursor. */
export function isRichWorkflowMemberOwnedBy(
  member: OrchestrationV2Subagent,
  node: OrchestrationV2ExecutionNode | undefined,
  coordinator: OrchestrationV2Subagent,
  coordinatorRoot: OrchestrationV2ExecutionNode,
): boolean {
  const index = member.presentation?.agentIndex;
  return (
    coordinator.origin === "provider_native" &&
    coordinator.presentation?.kind === "workflow" &&
    coordinator.nativeTaskRef?.driver === coordinator.driver &&
    coordinator.nativeTaskRef.strength === "strong" &&
    coordinatorRoot.kind === "root_turn" &&
    coordinatorRoot.runId === null &&
    coordinatorRoot.threadId === coordinator.childThreadId &&
    coordinatorRoot.parentNodeId === null &&
    coordinatorRoot.rootNodeId === coordinatorRoot.id &&
    coordinatorRoot.nativeItemRef?.driver === coordinator.driver &&
    coordinatorRoot.nativeItemRef.strength === "strong" &&
    coordinatorRoot.nativeItemRef.nativeId === coordinator.nativeTaskRef.nativeId &&
    member.id !== coordinator.id &&
    member.origin === "provider_native" &&
    member.driver === coordinator.driver &&
    member.providerInstanceId === coordinator.providerInstanceId &&
    member.presentation?.kind === "workflow_agent" &&
    member.presentation.workflowId === coordinator.id &&
    index !== undefined &&
    member.childThreadId !== null &&
    coordinator.workflow?.agents.filter((entry) => entry.index === index).length === 1 &&
    coordinator.workflow.agents.some(
      (entry) => entry.index === index && entry.childThreadId === member.childThreadId,
    ) &&
    member.threadId === coordinatorRoot.threadId &&
    member.parentNodeId === coordinatorRoot.id &&
    member.runId === null &&
    member.providerThreadId === null &&
    member.nativeTaskRef === null &&
    node !== undefined &&
    node.id === member.id &&
    node.kind === "subagent" &&
    node.threadId === member.threadId &&
    node.runId === null &&
    !node.countsForRun &&
    node.parentNodeId === coordinatorRoot.id &&
    node.rootNodeId === coordinatorRoot.id &&
    node.providerThreadId === null &&
    node.providerTurnId === null &&
    node.nativeItemRef === null &&
    node.runtimeRequestId === null &&
    node.checkpointScopeId === null
  );
}

/** Route a subagent row, tracking native workflow coordinators and their runless members. */
export function routeWorkflowSubagentEvent(
  event: SubagentUpdatedEvent,
  input: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
  ownership: {
    readonly ownsRun: boolean;
    readonly ownsChildThread: boolean;
    readonly releaseChildThread: (
      state: ProviderEventRoutingState,
      childThreadId: ThreadId | null,
      providerThreadId: ProviderThreadId | null,
    ) => ProviderEventRoutingState;
  },
): readonly [boolean, ProviderEventRoutingState] {
  const task = event.subagent;
  const belongs = ownership.ownsRun || ownership.ownsChildThread;
  const nativeWorkflow =
    task.presentation?.kind === "workflow" &&
    task.origin === "provider_native" &&
    task.nativeTaskRef?.strength === "strong" &&
    task.nativeTaskRef.driver === task.driver &&
    event.driver === task.driver &&
    task.driver === input.driver &&
    task.providerInstanceId === input.providerInstanceId;
  if (nativeWorkflow && task.threadId === input.threadId) {
    const coordinators = new Map(state.workflowCoordinators);
    const members = new Map(state.workflowMembers);
    const previous = coordinators.get(task.id);
    let routed = state;
    const workflowMemberParents = new Map(state.workflowMemberParents);
    if (
      ownership.ownsRun &&
      (previous === undefined ||
        (previous.nativeTaskRef?.nativeId === task.nativeTaskRef?.nativeId &&
          previous.providerInstanceId === task.providerInstanceId &&
          previous.driver === task.driver))
    ) {
      coordinators.set(task.id, task);
      if (task.childThreadId !== null) {
        for (const member of task.workflow?.agents ?? []) {
          if (member.childThreadId !== undefined) {
            workflowMemberParents.set(member.childThreadId, task.childThreadId);
          }
        }
      }
    } else if (
      previous?.nativeTaskRef?.nativeId === task.nativeTaskRef?.nativeId &&
      previous?.providerInstanceId === task.providerInstanceId &&
      previous?.driver === task.driver
    ) {
      // An authoritative resume may transfer this task to a later run.
      coordinators.delete(task.id);
      const child = previous.childThreadId === input.threadId ? null : previous.childThreadId;
      routed = ownership.releaseChildThread(
        routed,
        child,
        previous.providerThreadId === input.providerThreadId ? null : previous.providerThreadId,
      );
      if (child !== null) {
        const revokedThreads = new Set([child]);
        // Member conversations follow the exact coordinator that enrolled them.
        // Its authoritative transfer revokes their old subscriber too.
        for (const [memberThreadId, parentThreadId] of workflowMemberParents) {
          if (revokedThreads.has(parentThreadId)) {
            revokedThreads.add(memberThreadId);
            routed = ownership.releaseChildThread(routed, memberThreadId, null);
            workflowMemberParents.delete(memberThreadId);
          }
        }
      }
      for (const [id, member] of members) {
        if (member.parentNodeId === task.id) members.delete(id);
      }
    }
    return [
      belongs,
      {
        ...routed,
        workflowMemberParents,
        workflowCoordinators: coordinators,
        workflowMembers: members,
      },
    ];
  }
  if (belongs) {
    if (ownership.ownsRun && task.workflow !== undefined && task.childThreadId !== null) {
      const workflowMemberParents = new Map(state.workflowMemberParents);
      for (const member of task.workflow.agents) {
        if (member.childThreadId !== undefined) {
          workflowMemberParents.set(member.childThreadId, task.childThreadId);
        }
      }
      return [true, { ...state, workflowMemberParents }];
    }
    return [true, state];
  }
  const coordinator =
    task.parentNodeId === null ? undefined : state.workflowCoordinators.get(task.parentNodeId);
  const memberOwned = isWorkflowMemberOwnedBy(task, coordinator, event.driver);
  return memberOwned
    ? [true, { ...state, workflowMembers: new Map(state.workflowMembers).set(task.id, task) }]
    : [false, state];
}

interface RevokedWorkflowOwnership {
  readonly ids: ReadonlySet<NodeId>;
  readonly threadIds: ReadonlySet<ThreadId>;
}

const NOTHING_REVOKED: RevokedWorkflowOwnership = { ids: new Set(), threadIds: new Set() };

/** Workflow rows and child threads one routing step stopped owning. */
function revokedWorkflowOwnership(
  state: ProviderEventRoutingState,
  next: ProviderEventRoutingState,
): RevokedWorkflowOwnership {
  // Most routed events, such as each streaming delta, keep these collections as they are.
  if (
    state.workflowCoordinators === next.workflowCoordinators &&
    state.workflowMembers === next.workflowMembers &&
    state.ownedThreadIds === next.ownedThreadIds
  ) {
    return NOTHING_REVOKED;
  }
  const revokedIds = new Set<NodeId>([
    ...Array.from(state.workflowCoordinators.keys()).filter(
      (id) => !next.workflowCoordinators.has(id),
    ),
    ...Array.from(state.workflowMembers.keys()).filter((id) => !next.workflowMembers.has(id)),
  ]);
  const revokedThreadIds = new Set(
    Array.from(state.ownedThreadIds).filter((id) => !next.ownedThreadIds.has(id)),
  );
  return { ids: revokedIds, threadIds: revokedThreadIds };
}

/** Workflow rows and child threads one routed event stopped owning, or undefined if none. */
export function revokedOwnershipForEvent(
  event: ProviderAdapterEvent,
  previous: ProviderEventRoutingState,
  next: ProviderEventRoutingState,
): RevokedWorkflowOwnership | undefined {
  const revoked = revokedWorkflowOwnership(previous, next);
  if (revoked.ids.size === 0 && revoked.threadIds.size === 0) return undefined;
  if (
    event.type === "subagent.updated" &&
    event.subagent.childThreadId !== null &&
    revoked.threadIds.has(event.subagent.childThreadId)
  ) {
    return { ...revoked, ids: new Set([...revoked.ids, event.subagent.id]) };
  }
  return revoked;
}
