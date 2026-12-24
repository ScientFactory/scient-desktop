import { PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { ScientChunkedFileUploadsCapability } from "@t3tools/contracts/scient/chunkedAttachmentUpload";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  isDirectUploadConnection,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";

/**
 * The chunked upload a server offers this client, or null to send the file in one request: the
 * route is direct and takes the file whole, or the server is older and offers none.
 */
export function scientChunkedUploadCapability(
  config: Pick<ServerConfig, "environment"> | null | undefined,
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null,
): ScientChunkedFileUploadsCapability | null {
  const capabilities = config?.environment.capabilities;
  const chunked = capabilities?.scientChunkedFileUploads;
  const fileAttachments = capabilities?.fileAttachments;
  if (chunked === undefined || fileAttachments === undefined) return null;
  return isDirectUploadConnection(connection, fileAttachments.tailscalePeer) ? null : chunked;
}

/** The largest file the chunked route takes, never past what a turn may reference. */
export function scientChunkedFileAttachmentBytes(
  capability: ScientChunkedFileUploadsCapability,
): number {
  return Math.min(capability.maxUploadBytes, PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES);
}
