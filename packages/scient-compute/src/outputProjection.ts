import type { ComputeOutput } from "./contract.ts";
import type {
  ComputeDisplayId,
  ComputeDisplayOutput,
  ComputeRepresentationBundle,
} from "./representation.ts";

type ComputeNonDisplayOutput = Exclude<ComputeOutput, ComputeDisplayOutput>;

/** One currently visible rich result derived from immutable display facts. */
export interface ComputeProjectedRepresentation {
  readonly _tag: "representation";
  readonly kind: "display-data" | "execute-result";
  readonly sequence: number;
  readonly observedAt: string;
  readonly revisionSequence: number;
  readonly revisedAt: string;
  readonly bundle: ComputeRepresentationBundle;
  readonly displayId: ComputeDisplayId | null;
  readonly executionCount: number | null;
}

export type ComputeProjectedOutput = ComputeNonDisplayOutput | ComputeProjectedRepresentation;

function isRuntimePresentation(output: ComputeProjectedOutput): boolean {
  return output._tag !== "system";
}

function clearRuntimePresentation(
  outputs: ReadonlyArray<ComputeProjectedOutput>,
): ReadonlyArray<ComputeProjectedOutput> {
  return outputs.filter((output) => !isRuntimePresentation(output));
}

function isOutputProducingFact(output: ComputeOutput): boolean {
  return output._tag !== "system" && output._tag !== "clear-output";
}

/**
 * Project one execution or notebook cell output area in durable append order, within one session
 * generation; display IDs cannot cross restart. Updates preserve display identity/position,
 * deferred clear waits for output, and Scient integrity facts survive runtime clears because they
 * are history evidence.
 */
export function projectComputeOutputs(
  transcript: ReadonlyArray<ComputeOutput>,
): ReadonlyArray<ComputeProjectedOutput> {
  let outputs: ComputeProjectedOutput[] = [];
  let clearOnNextOutput = false;
  const createdAtFact = new Map<ComputeProjectedRepresentation, number>();
  const latestDisplayUpdates = new Map<
    ComputeDisplayId,
    {
      readonly factIndex: number;
      readonly sequence: number;
      readonly observedAt: string;
      readonly bundle: ComputeRepresentationBundle;
    }
  >();

  for (let factIndex = 0; factIndex < transcript.length; factIndex += 1) {
    const output = transcript[factIndex];
    if (output === undefined) continue;

    if (output._tag === "clear-output") {
      if (output.wait) clearOnNextOutput = true;
      else {
        outputs = [...clearRuntimePresentation(outputs)];
        clearOnNextOutput = false;
      }
      continue;
    }

    if (clearOnNextOutput && isOutputProducingFact(output)) {
      outputs = [...clearRuntimePresentation(outputs)];
      clearOnNextOutput = false;
    }

    if (output._tag === "display-update") {
      latestDisplayUpdates.set(output.displayId, {
        factIndex,
        sequence: output.sequence,
        observedAt: output.observedAt,
        bundle: output.bundle,
      });
      continue;
    }

    if (output._tag === "display-data" || output._tag === "execute-result") {
      const projected: ComputeProjectedRepresentation = {
        _tag: "representation",
        kind: output._tag,
        sequence: output.sequence,
        observedAt: output.observedAt,
        revisionSequence: output.sequence,
        revisedAt: output.observedAt,
        bundle: output.bundle,
        displayId: output._tag === "display-data" ? output.displayId : null,
        executionCount: output._tag === "execute-result" ? output.executionCount : null,
      };
      outputs.push(projected);
      createdAtFact.set(projected, factIndex);
      continue;
    }

    outputs.push(output);
  }

  return outputs.map((output) => {
    if (output._tag !== "representation" || output.displayId === null) return output;
    const update = latestDisplayUpdates.get(output.displayId);
    const createdAt = createdAtFact.get(output);
    if (update === undefined || createdAt === undefined || update.factIndex <= createdAt) {
      return output;
    }
    return {
      ...output,
      bundle: update.bundle,
      revisionSequence: update.sequence,
      revisedAt: update.observedAt,
    };
  });
}
