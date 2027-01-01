/** The orchestrator's dispatch helpers, as Scient's dispatch handlers receive them. */
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";

import type { OrchestratorDispatchError } from "../Orchestrator.ts";

export type EmitEvent = <Event extends OrchestrationV2DomainEvent>(
  event: Omit<Event, "id">,
) => Effect.Effect<Event, OrchestratorDispatchError>;

export type Emit = (
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  command: OrchestrationV2ServerCommand,
) => EmitEvent;

export type MapDispatchError = (
  command: OrchestrationV2ServerCommand,
) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, OrchestratorDispatchError, R>;
