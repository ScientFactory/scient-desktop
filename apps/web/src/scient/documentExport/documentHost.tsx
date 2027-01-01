import { useAtomMount, useAtomSet } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ControlledHtmlPdfRenderResult } from "@t3tools/contracts/htmlPdfBuild";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientDocumentHostOperation,
  ScientDocumentHostRequest,
} from "@t3tools/contracts/scientDocumentHost";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { previewBridge } from "~/components/preview/previewBridge";
import { randomUUID } from "~/lib/utils";
import {
  openPanelInPlace,
  rightPanelHostRef,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import { useServerConfigs } from "~/state/entities";
import { useEnvironments, useEnvironmentHttpBaseUrl } from "~/state/environments";
import { scientDocumentPdfEnvironment } from "~/state/scientDocumentPdf";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestActiveSurfaceDeparture } from "../fileSurfaces/activeSurfaceDeparture";
import { scientGeneratedPdfSurface } from "../rightPanel/surfaces";
import { renderDocumentPagePdfForHost } from "./documentPagePdf";
import {
  createScientDocumentHostRequestConsumerAtom,
  ScientDocumentHostExecutionError,
  type ScientDocumentRequestHandler,
} from "./documentHostRequestConsumer";

/** Controlled document operations; none needs or creates an interactive browser tab. */
export async function executeScientDocumentHostRequest(
  environmentId: EnvironmentId,
  httpBaseUrl: string | null,
  request: ScientDocumentHostRequest,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  const threadRef = { environmentId, threadId: request.threadId };
  switch (request.operation) {
    case "documentPdfRender": {
      const bridge = previewBridge;
      if (!bridge || httpBaseUrl === null)
        throw new ScientDocumentHostExecutionError({
          message: "The desktop document renderer is unavailable.",
        });
      const sourceUrl = resolveAssetUrl(httpBaseUrl, request.input.assetRelativeUrl);
      if (sourceUrl === null)
        throw new ScientDocumentHostExecutionError({
          message: "The signed HTML source URL is invalid.",
        });
      const artifact = await bridge.renderHtmlPdf(sourceUrl);
      signal?.throwIfAborted();
      return {
        title: artifact.title,
        sourceUrl: artifact.sourceUrl,
        profile: artifact.profile,
        media: artifact.media,
        warnings: artifact.warnings,
        sourceSignals: artifact.sourceSignals,
        blockedRequestCount: artifact.blockedRequestCount,
        bytesBase64: Base64Url.encode(artifact.data),
      } satisfies ControlledHtmlPdfRenderResult;
    }
    case "documentWordView": {
      const { renderWordPages } = await import("./wordPages");
      return renderWordPages(request.input, signal);
    }
    case "documentPagePdfRender": {
      if (httpBaseUrl === null)
        throw new ScientDocumentHostExecutionError({
          message: "The environment connection is unavailable.",
        });
      const rendered = await renderDocumentPagePdfForHost(httpBaseUrl, request.input);
      signal?.throwIfAborted();
      return rendered;
    }
    case "documentFilePresent": {
      const { relativePath } = request.input;
      const panelRef = rightPanelHostRef(threadRef);
      const panelKey = scopedThreadKey(panelRef);
      // The broker picks one renderer. Only claim selection in the window elected for this panel.
      const desktop = typeof window === "undefined" ? undefined : window.desktopBridge;
      if (desktop) {
        const chosen = await desktop
          .receivesPreviewReveal?.(panelKey, `file:${request.requestId}`)
          .catch(() => false);
        signal?.throwIfAborted();
        if (!chosen) return {};
      }

      let panelPath = projectPanelPath(relativePath);
      if (panelKey !== scopedThreadKey(threadRef)) {
        const { resolvePanelFilePath, threadPanelRoot } =
          await import("~/components/chat/ChatMarkdownMedia");
        signal?.throwIfAborted();
        const root = threadPanelRoot(threadRef);
        if (panelRef.environmentId !== environmentId || !root || !threadPanelRoot(panelRef))
          return {};
        panelPath = resolvePanelFilePath(threadRef, panelPath, root);
      }
      if (scopedThreadKey(rightPanelHostRef(threadRef)) !== panelKey) return {};
      // A held departure must not steal focus later, after the agent has reported unconfirmed.
      let allowed = false;
      requestActiveSurfaceDeparture(panelRef, `file:${panelPath}`, () => {
        allowed = true;
      });
      if (!allowed) return {};

      const panels = useRightPanelStore.getState();
      const existing = panels.byThreadKey[panelKey]?.surfaces.find(
        (surface) =>
          surface.kind === "file" && !surface.attachment && surface.relativePath === panelPath,
      );
      // Reopening would issue another reveal and reset how the reader is displaying the file.
      openPanelInPlace(() => {
        if (existing) {
          panels.keepFile(threadRef, panelPath);
          panels.activateSurface(threadRef, existing.id);
        } else {
          panels.openFile(threadRef, panelPath);
        }
      });
      const selected = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        panelRef,
      );
      return selected?.kind === "file" &&
        !selected.attachment &&
        selected.relativePath === panelPath
        ? { relativePath }
        : {};
    }
    case "documentPdfPresent":
      if (request.input.source._tag !== "generated-pdf")
        throw new ScientDocumentHostExecutionError({
          message: "The document build returned an unsupported PDF source.",
        });
      useRightPanelStore
        .getState()
        .openScient(threadRef, scientGeneratedPdfSurface(request.input.source));
      return {};
    case "documentLatexPresent": {
      const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
      // A rebuild updates the existing editor and reader through their subscriptions.
      // Reopening it would replace its reveal requests and force a new view.
      const alreadyOpen = panel?.surfaces.some(
        (surface) =>
          surface.kind === "file" &&
          !surface.attachment &&
          (surface.relativePath === request.input.sourcePath ||
            surface.relativePath === request.input.rootSourcePath ||
            surface.latexRootRelativePath === request.input.rootSourcePath),
      );
      if (alreadyOpen) return {};
      useRightPanelStore.getState().openFile(threadRef, request.input.sourcePath, undefined, {
        latexPreviewMode: "split",
        latexRootRelativePath: request.input.rootSourcePath,
      });
      return {};
    }
  }
}

function ScientDocumentEnvironmentHost(props: {
  readonly environmentId: EnvironmentId;
  readonly supportedOperations: ReadonlyArray<ScientDocumentHostOperation>;
}) {
  const { environmentId } = props;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const [clientId] = useState(() => `scient-documents-${randomUUID()}`);
  const requestsAtom = scientDocumentPdfEnvironment.hostRequests({
    environmentId,
    input: { clientId, environmentId, supportedOperations: [...props.supportedOperations] },
  });
  const handle = (request: ScientDocumentHostRequest, signal: AbortSignal) =>
    executeScientDocumentHostRequest(environmentId, httpBaseUrl, request, signal);
  const [requestHandlerAtom] = useState(() => Atom.make<ScientDocumentRequestHandler>({ handle }));
  const setRequestHandler = useAtomSet(requestHandlerAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the request-handler atom registry in step with the latest handle callback
  useEffect(() => {
    setRequestHandler({ handle });
  }, [handle, setRequestHandler]);
  return (
    <ScientDocumentHostRequestConsumer
      clientId={clientId}
      environmentId={environmentId}
      requestHandlerAtom={requestHandlerAtom}
      requestsAtom={requestsAtom}
    />
  );
}

/**
 * The consumer is cached on these props alone. A new server URL only swaps the request
 * handler; recreating the consumer would replay the stream's cached request.
 */
function ScientDocumentHostRequestConsumer(
  props: Omit<Parameters<typeof createScientDocumentHostRequestConsumerAtom>[0], "respond">,
) {
  const respond = useAtomCommand(scientDocumentPdfEnvironment.respondToHost, {
    reportFailure: false,
  });
  const { environmentId } = props;
  const consumerAtom = createScientDocumentHostRequestConsumerAtom({
    ...props,
    respond: (response) => respond({ environmentId, input: response }),
  });
  useAtomMount(consumerAtom);
  return null;
}

/** Host lifetime follows desktop environment connections, including background document builds. */
export function ScientDocumentHosts() {
  const { environments } = useEnvironments();
  const configs = useServerConfigs();
  if (typeof window === "undefined" || !window.desktopBridge) return null;
  const supportedOperations: ScientDocumentHostOperation[] = [
    "documentPdfPresent",
    "documentLatexPresent",
  ];
  if (previewBridge?.renderHtmlPdf) supportedOperations.push("documentPdfRender");
  if (window.desktopBridge.renderDocumentPagePdf) supportedOperations.push("documentPagePdfRender");
  return (
    <>
      {environments.map((environment) => (
        <ScientDocumentEnvironmentHost
          key={environment.environmentId}
          environmentId={environment.environmentId}
          supportedOperations={
            configs.get(environment.environmentId)?.environment.capabilities.wordEditor
              ? [...supportedOperations, "documentFilePresent", "documentWordView"]
              : supportedOperations
          }
        />
      ))}
    </>
  );
}
