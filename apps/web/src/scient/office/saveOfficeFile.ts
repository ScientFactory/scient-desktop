import { saveEnvironmentOfficeFile } from "@t3tools/client-runtime/state/scient-project";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { runtime } from "~/lib/runtime";
import { readPreparedConnection } from "~/state/session";

/** Reuse the mutation ID and exact bytes until this save has a definite outcome. */
export async function saveOfficeFile(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly bytes: Uint8Array;
  readonly expectedRevision: string;
  readonly mutationId: string;
}) {
  const prepared = readPreparedConnection(input.environmentId);
  if (!prepared) throw new Error("The project is disconnected.");
  return runtime.runPromise(saveEnvironmentOfficeFile({ ...input, prepared }));
}
