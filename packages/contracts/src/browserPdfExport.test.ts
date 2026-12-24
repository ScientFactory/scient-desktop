import { describe, expect, it } from "vite-plus/test";

import {
  ArtifactProducerId,
  LogicalDocumentKey,
  ProducingOperationId,
} from "@scientfactory/document-artifacts";
import * as Schema from "effect/Schema";

import {
  ServerBrowserPdfExportInput,
  ServerBrowserDocumentNavigateInput,
} from "./browserPdfExport.ts";

const input = {
  logicalDocumentKey: LogicalDocumentKey.make("browser-export:fixture"),
  operationId: ProducingOperationId.make("browser-export-op"),
  producerId: ArtifactProducerId.make("browser.export"),
};
const decodeServerBrowserPdfExportInput = Schema.decodeUnknownSync(ServerBrowserPdfExportInput);
const decodeServerBrowserDocumentNavigateInput = Schema.decodeUnknownSync(
  ServerBrowserDocumentNavigateInput,
);

describe("remote live browser PDF contracts", () => {
  const target = {
    threadId: "remote-thread",
    tabId: "remote-tab",
    expectedServerEpoch: "remote-epoch",
    expectedSourceUrl: "https://example.test/current",
  };
  it("requires a live tab epoch and page URL and exposes no caller-selected workspace", () => {
    const decoded = decodeServerBrowserPdfExportInput({
      ...target,
      logicalDocumentKey: input.logicalDocumentKey,
      operationId: input.operationId,
      producerId: input.producerId,
      workspaceRoot: "/outside/the/thread",
    });
    expect(decoded).not.toHaveProperty("workspaceRoot");
    expect(() =>
      decodeServerBrowserPdfExportInput({
        ...decoded,
        expectedServerEpoch: "",
      }),
    ).toThrow();
    expect(() =>
      decodeServerBrowserPdfExportInput({ ...decoded, expectedSourceUrl: "" }),
    ).toThrow();
  });
  it("carries the controlling viewer generation for navigation and rejects malformed generations", () => {
    const navigate = {
      ...target,
      authorizedUrl: "https://example.test/renewed",
      controllingViewerId: "private-viewer",
      expectedControlGeneration: 3,
    };
    expect(decodeServerBrowserDocumentNavigateInput(navigate)).toEqual(navigate);
    expect(() =>
      decodeServerBrowserDocumentNavigateInput({
        ...navigate,
        expectedControlGeneration: -1,
      }),
    ).toThrow();
  });
});
