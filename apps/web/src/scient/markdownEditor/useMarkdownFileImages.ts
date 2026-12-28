import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { refreshProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import { useMediaActionUrl } from "~/components/media/MediaActions";
import { copyStaticImage, downloadStaticImage } from "~/components/preview/staticImageActions";
import { toastManager } from "~/components/ui/toast";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { ScientImageAction } from "~/scient/images/ScientImageControls";
import { assetEnvironment } from "~/state/assets";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { uploadMarkdownImage } from "./assets/client";
import { offerLostImage } from "./host/lostImageToast";
import type { UploadedImagePlacement } from "./host/uploadedImagePlacement";
import { resolveMarkdownImageSource } from "./markdownImageSource";

/** Showing, acting on and adding the images of one document. */
export function useMarkdownFileImages(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The document holding the images. */
  readonly documentPath: string;
  readonly threadRef: ScopedThreadRef;
  /** Opens a workspace file, or answers false when it is no longer there. */
  readonly openIfListed: (relativePath: string) => Promise<boolean>;
}) {
  const { environmentId, cwd, documentPath, threadRef, openIfListed } = input;
  const m = useMessages();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    // New sources and explicit viewing/refresh requests renew expired display access.
    refresh: true,
  });
  const resolveImageActionUrl = useMediaActionUrl();

  const resolveImageSource = async (authoredSource: string): Promise<string | null> => {
    const source = resolveMarkdownImageSource(authoredSource, {
      cwd,
      documentPath,
      threadRef,
    });
    if (!source) return null;
    if (source.kind === "direct") return source.url;
    if (!httpBaseUrl) return null;
    const result = await createAssetUrl({
      environmentId,
      input: { resource: source.resource },
    });
    if (result._tag === "Failure") return null;
    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    return url === null ? null : `${url}${source.suffix}`;
  };
  const uploadImage = async (file: File) => {
    const result = await uploadMarkdownImage(environmentId, {
      cwd,
      documentRelativePath: documentPath,
      file,
    });
    refreshProjectEntriesQuery(environmentId, cwd);
    return {
      src: result.markdownSource,
      alt: file.name.replace(/\.[^.]+$/u, ""),
    };
  };
  const imageOptions = {
    resolveImageActions: (authoredSource: string): readonly ScientImageAction[] => {
      const source = resolveMarkdownImageSource(authoredSource, {
        cwd,
        documentPath,
        threadRef,
      });
      const copyText = async (value: string) => {
        if (!(await writeTextToClipboard(value, namedClipboardTarget("image source")))) {
          throw new Error(m(msg("The image source could not be copied.")));
        }
      };
      const actions: ScientImageAction[] = [
        {
          id: "copy-source",
          label: m(msg("Copy image source")),
          run: () => copyText(authoredSource),
        },
      ];
      if (!source) return actions;
      const location =
        source.kind === "direct"
          ? { src: source.url }
          : {
              src: null,
              asset: { environmentId, resource: source.resource },
            };
      actions.unshift(
        {
          id: "copy-image",
          label: m(msg("Copy image")),
          run: () => copyStaticImage(resolveImageActionUrl(location)),
        },
        {
          id: "download",
          label: m(msg("Download original")),
          run: async () =>
            downloadStaticImage(await resolveImageActionUrl(location), source.fileName),
        },
      );
      if (source.kind === "workspace") {
        actions.push(
          {
            id: "copy-relative-path",
            label: m(msg("Copy relative path")),
            run: () => copyText(source.relativePath),
          },
          {
            id: "copy-full-path",
            label: m(msg("Copy full path")),
            run: () => copyText(source.absolutePath),
          },
          {
            id: "open-file",
            label: m(msg("Open image file")),
            closeViewer: true,
            run: async () => {
              // Resolve availability before switching files, matching ordinary workspace links.
              if (!(await openIfListed(source.relativePath)))
                throw new Error(m(msg("The image file is no longer available.")));
            },
          },
        );
      }
      return actions;
    },
    onImageError: (error: unknown) => {
      toastManager.add({
        type: "error",
        title: m(msg("Image action failed")),
        description:
          error instanceof Error ? error.message : m(msg("The image action could not finish.")),
      });
    },
  };
  const onImageUploadFailure = (error: unknown, placement?: UploadedImagePlacement) => {
    if (placement) {
      offerLostImage(placement, m);
      return;
    }
    toastManager.add({
      type: "error",
      title: m(msg("Unable to add image")),
      description: error instanceof Error ? error.message : m(msg("The image upload failed.")),
    });
  };
  return { resolveImageSource, uploadImage, imageOptions, onImageUploadFailure };
}
