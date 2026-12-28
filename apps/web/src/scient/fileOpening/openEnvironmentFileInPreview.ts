import { type AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentFilePath } from "@t3tools/contracts/fileOpening";
import type { AssetCreateUrlResult, AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { resolveAssetUrl } from "~/assets/assetUrls";
import {
  BrowserPreviewUnavailableError,
  type BrowserSettingsReadError,
  openUrlInPreview,
  type OpenPreviewMutation,
} from "~/browser/openFileInPreview";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { useHtmlPdfSourceStore } from "../documentExport/htmlPdfSourceStore";
import { rightPanelHostRef } from "~/rightPanelStore";

export function environmentFileAssetResource(input: {
  readonly path: string;
  readonly access?: "exact" | "html-document";
}): AssetResource {
  return {
    _tag: "environment-file",
    path: EnvironmentFilePath.make(input.path),
    access: input.access ?? "exact",
  };
}

export async function openEnvironmentFileInPreview<AssetError, PreviewError>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly path: string;
  readonly httpBaseUrl: string;
  readonly createAssetUrl: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly resource: AssetResource };
  }) => Promise<AtomCommandResult<AssetCreateUrlResult, AssetError>>;
  readonly openPreview: OpenPreviewMutation<PreviewError>;
  readonly isCurrent?: () => boolean;
}): Promise<
  AtomCommandResult<
    void,
    AssetError | PreviewError | BrowserPreviewUnavailableError | BrowserSettingsReadError
  >
> {
  // Read before the first await: readers look the file up by the panel's thread.
  const hostRef = rightPanelHostRef(input.threadRef);
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  if (!isPreviewAvailableFor(input.threadRef.environmentId)) {
    return AsyncResult.failure(
      Cause.fail(
        new BrowserPreviewUnavailableError({
          message: "The integrated browser is unavailable in this runtime.",
        }),
      ),
    );
  }
  const assetResult = await input.createAssetUrl({
    environmentId: input.threadRef.environmentId,
    input: {
      resource: environmentFileAssetResource({
        path: input.path,
        access: "html-document",
      }),
    },
  });
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  if (assetResult._tag === "Failure") return AsyncResult.failure(assetResult.cause);
  const assetUrl = resolveAssetUrl(input.httpBaseUrl, assetResult.value.relativeUrl);
  if (assetUrl === null) {
    return AsyncResult.failure(
      Cause.die(new Error("The environment returned an invalid asset URL.")),
    );
  }
  return openUrlInPreview({
    threadRef: input.threadRef,
    url: assetUrl,
    openPreview: input.openPreview,
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
    onOpened: (snapshot) => {
      useHtmlPdfSourceStore.getState().bind({
        threadRef: hostRef,
        tabId: snapshot.tabId,
        authorizedUrl: assetUrl,
        source: {
          _tag: "environment-html",
          environmentId: input.threadRef.environmentId,
          canonicalPath: EnvironmentFilePath.make(assetResult.value.sourcePath ?? input.path),
        },
      });
    },
  });
}
