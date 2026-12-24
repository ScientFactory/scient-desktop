import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { SCIENT_CHUNKED_FILE_UPLOADS_CAPABILITY } from "@t3tools/contracts/scient/chunkedAttachmentUpload";
import type { ServerConfig } from "@t3tools/contracts/server";
import { BearerConnectionTarget, RelayConnectionTarget } from "@t3tools/client-runtime/connection";
import { describe, expect, it } from "vite-plus/test";

import { environmentFileUploadLimit } from "../../components/chat/composerAttachmentFiles";
import { scientChunkedUploadCapability } from "./chunkedUploadCapability";

const environmentFileAttachmentBytes = (...input: Parameters<typeof environmentFileUploadLimit>) =>
  environmentFileUploadLimit(...input).maxFileAttachmentBytes;

const environmentId = EnvironmentId.make("environment-1");

const relay = {
  target: new RelayConnectionTarget({ environmentId, label: "Desk" }),
  httpBaseUrl: "https://prod-abc123.scientusercontent.com/",
};
const loopback = {
  target: new BearerConnectionTarget({ environmentId, label: "Desk", connectionId: "lo" }),
  httpBaseUrl: "http://127.0.0.1:3773/",
};
const lan = {
  target: new BearerConnectionTarget({ environmentId, label: "Desk", connectionId: "lan" }),
  httpBaseUrl: "http://192.168.1.10:3773/",
};

const config = (
  capabilities: Partial<ServerConfig["environment"]["capabilities"]>,
): Pick<ServerConfig, "environment"> =>
  ({
    environment: { capabilities: { repositoryIdentity: true, ...capabilities } },
  }) as Pick<ServerConfig, "environment">;

const olderServer = config({
  fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
});
const chunkingServer = config({
  fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
  scientChunkedFileUploads: SCIENT_CHUNKED_FILE_UPLOADS_CAPABILITY,
});

describe("chunked upload capability", () => {
  it("keeps the single-request limit against an older server", () => {
    expect(scientChunkedUploadCapability(olderServer, relay)).toBeNull();
    expect(environmentFileAttachmentBytes(olderServer, relay)).toBe(
      PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    );
    expect(environmentFileAttachmentBytes(olderServer, lan)).toBe(
      PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    );
  });

  it("takes files up to the direct limit through the relay", () => {
    expect(scientChunkedUploadCapability(chunkingServer, relay)).toEqual(
      SCIENT_CHUNKED_FILE_UPLOADS_CAPABILITY,
    );
    expect(environmentFileAttachmentBytes(chunkingServer, relay)).toBe(
      PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
    );
  });

  it("leaves a direct route, on this machine or a LAN, to its single request", () => {
    // The server offers the direct limit to a socket from this machine, the LAN or Tailscale.
    const direct = config({
      fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES },
      scientChunkedFileUploads: SCIENT_CHUNKED_FILE_UPLOADS_CAPABILITY,
    });
    for (const connection of [loopback, lan]) {
      expect(scientChunkedUploadCapability(direct, connection)).toBeNull();
      expect(environmentFileAttachmentBytes(direct, connection)).toBe(
        PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
      );
    }
  });

  it("takes nothing from a server without file attachments", () => {
    expect(scientChunkedUploadCapability(null, relay)).toBeNull();
    expect(environmentFileAttachmentBytes(null, relay)).toBeNull();
  });
});
