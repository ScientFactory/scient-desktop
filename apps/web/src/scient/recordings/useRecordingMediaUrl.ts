import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { EnvironmentFilePath } from "@t3tools/contracts/fileOpening";
import { useGT } from "gt-react";
import { useState } from "react";
import { fail } from "../../lib/compilerSafe";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import type { Project } from "./recordingTypes";
import { useRecordingRead } from "./useRecordingRead";

/** A playable link to a project file; `renew` asks for a new one once the old link expired. */
export function useRecordingMediaUrl(project: Project, source: string | undefined) {
  const gt = useGT();
  const baseUrl = useEnvironmentHttpBaseUrl(project.environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  const [refresh, setRefresh] = useState(0);
  const query = useRecordingRead(
    baseUrl && source ? source : "",
    async () => {
      const request = {
        environmentId: project.environmentId,
        input: {
          resource: {
            _tag: "environment-file" as const,
            path: EnvironmentFilePath.make(source!),
            access: "exact" as const,
          },
        },
      };
      // The link is cached per file; after it expired, ask the server for a new one.
      if (refresh > 0) appAtomRegistry.refresh(assetEnvironment.createUrl(request));
      const result = await createAssetUrl(request);
      if (result._tag === "Failure") fail(gt`Could not open the recording`);
      return resolveAssetUrl(baseUrl!, result.value.relativeUrl);
    },
    undefined,
    refresh,
  );
  return {
    data: query.data,
    isError: query.isError,
    renew: () => setRefresh((value) => value + 1),
  };
}
