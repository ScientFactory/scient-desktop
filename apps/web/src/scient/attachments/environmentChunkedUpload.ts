import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSession, readPreparedConnection } from "../../state/session";
import { scientChunkedUploadCapability } from "./chunkedUploadCapability";

/** The chunk size to send this file with now, or null when it goes in one request. */
export function scientChunkedUploadChunkBytes(
  environmentId: EnvironmentId,
  sizeBytes: number,
): number | null {
  if (sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES) return null;
  // Capabilities are fixed for a server process, so the config captured when the session
  // connected is enough, and the upload queue does not load every environment's live state.
  const capability = scientChunkedUploadCapability(
    appAtomRegistry.get(environmentSession.initialConfigValueAtom(environmentId)),
    readPreparedConnection(environmentId),
  );
  return capability === null ? null : capability.chunkBytes;
}
