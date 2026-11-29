import { unpinScientProjectWork } from "../projectPins.ts";
import type { ScientSourceActor } from "../model.ts";

export function unpinByCitationKey(input: {
  readonly projectRoot: string;
  readonly citationKey: string;
  readonly actor: ScientSourceActor;
}) {
  return unpinScientProjectWork({ ...input, library: null });
}
