import { saveEnvironmentOfficeFile } from "@t3tools/client-runtime/state/scient-project";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { runtime } from "~/lib/runtime";
import { readPreparedConnection } from "~/state/session";

/** Hash the original download, before the viewer normalizes XML or repacks the ZIP. */
export async function officeRevision(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "sha256:" + Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
  );
}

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
