// SCIENT-OWNED: Scient's saves confirm the editor's copy with the revision the
// server wrote. T3's `confirmProjectFileQueryData` takes it as optional only so
// T3's retained fileSaveSessions.ts compiles; this keeps it required for Scient.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { confirmProjectFileQueryData } from "~/components/files/projectFilesQueryState";

export function confirmSavedProjectFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  revision: string,
): boolean {
  return confirmProjectFileQueryData(environmentId, cwd, relativePath, contents, revision);
}
