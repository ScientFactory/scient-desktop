import { type EnvironmentId, PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import { scientChunkedUploadCapability } from "./chunkedUploadCapability";

/** The chunk size to send this file with now, or null when it goes in one request. */
export function scientChunkedUploadChunkBytes(
  environmentId: EnvironmentId,
  sizeBytes: number,
): number | null {
  if (sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES) return null;
  const capability = scientChunkedUploadCapability(
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId),
    readPreparedConnection(environmentId),
  );
  return capability === null ? null : capability.chunkBytes;
}
