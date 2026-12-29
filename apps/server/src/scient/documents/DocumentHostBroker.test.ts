import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as PreviewBroker from "../../mcp/PreviewAutomationBroker.ts";
import * as DocumentBroker from "./DocumentHostBroker.ts";

const scope = {
  environmentId: EnvironmentId.make("environment:separate-hosts"),
  threadId: ThreadId.make("thread:separate-hosts"),
  providerSessionId: "provider-session:separate-hosts",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview", "documents:build"] as const),
  issuedAt: 1,
};

it.effect("keeps browser and document leases independent", () =>
  Effect.gen(function* () {
    const browser = yield* PreviewBroker.PreviewAutomationBroker;
    const documents = yield* DocumentBroker.DocumentHostBroker;
    const routed: string[] = [];
    const browserReady = yield* Deferred.make<void>();
    const documentsReady = yield* Deferred.make<void>();
    const browserEvents = yield* browser.connect({
      clientId: "physical-browser",
      environmentId: scope.environmentId,
      supportedOperations: ["open"],
    });
    const documentEvents = yield* documents.connect({
      clientId: "physical-documents",
      environmentId: scope.environmentId,
      supportedOperations: ["documentPdfRender"],
    });
    yield* Stream.runForEach(browserEvents, (event) => {
      if (event.type === "connected")
        return Deferred.succeed(browserReady, undefined).pipe(Effect.asVoid);
      routed.push("browser");
      return browser
        .respond({
          clientId: "physical-browser",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: { browser: true },
        })
        .pipe(Effect.asVoid);
    }).pipe(Effect.forkScoped);
    yield* Stream.runForEach(documentEvents, (event) => {
      if (event.type === "connected")
        return Deferred.succeed(documentsReady, undefined).pipe(Effect.asVoid);
      routed.push("document");
      expect(event.request.operation).toBe("documentPdfRender");
      return documents
        .respond({
          clientId: "physical-documents",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: { document: true },
        })
        .pipe(Effect.asVoid);
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(browserReady);
    yield* Deferred.await(documentsReady);
    const browse = browser.invoke({ scope, operation: "open", input: {} });
    const render = documents.invoke({
      scope,
      operation: "documentPdfRender",
      input: { assetRelativeUrl: "/api/assets/token/index.html" },
    });
    yield* browse;
    yield* render;
    // Existing affinity survives the other domain's request.
    yield* browse;
    yield* render;
    expect(routed).toEqual(["browser", "document", "browser", "document"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(PreviewBroker.layer, DocumentBroker.layer).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("only sends file opens to an opted-in document host and carries its receipt back", () =>
  Effect.gen(function* () {
    const documents = yield* DocumentBroker.DocumentHostBroker;
    const relativePath = "paper/עברית.docx";
    const open = documents.invoke<{ readonly relativePath: string }>({
      scope,
      operation: "documentFilePresent",
      input: { relativePath },
    });
    for (const clientId of ["legacy", "current"]) {
      const ready = yield* Deferred.make<void>();
      const events = yield* documents.connect({
        clientId,
        environmentId: scope.environmentId,
        ...(clientId === "current"
          ? { supportedOperations: ["documentFilePresent" as const] }
          : {}),
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected")
          return Deferred.succeed(ready, undefined).pipe(Effect.asVoid);
        expect(clientId).toBe("current");
        expect(event.request).toMatchObject({
          operation: "documentFilePresent",
          threadId: scope.threadId,
          input: { relativePath },
        });
        return documents
          .respond({
            clientId,
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: { relativePath },
          })
          .pipe(Effect.asVoid);
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(ready);
      if (clientId === "legacy")
        expect((yield* Effect.flip(open))._tag).toBe("PreviewAutomationNoAvailableHostError");
    }
    expect(yield* open).toEqual({ relativePath });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      DocumentBroker.layer.pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
