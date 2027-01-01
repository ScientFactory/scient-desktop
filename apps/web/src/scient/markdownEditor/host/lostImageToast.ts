import type { ToastManagerAddOptions } from "@base-ui/react/toast";
import { msg } from "gt-react";
import { toastManager, type ThreadToastData } from "~/components/ui/toast";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { MessageResolver } from "~/i18n/messages";
import type { UploadedImagePlacement } from "./uploadedImagePlacement";

/**
 * An image uploaded but its place is gone. The writer inserts it at the caret of this document's
 * shown Rendered view, or copies its Markdown; the clipboard changes only on that click.
 */
export function offerLostImage(placement: UploadedImagePlacement, m: MessageResolver) {
  const copy = {
    children: m(msg("Copy Markdown")),
    onClick: () => {
      void writeTextToClipboard(placement.markdown, namedClipboardTarget("image Markdown")).then(
        (copied) =>
          toastManager.update(
            toast,
            copied
              ? {
                  type: "success",
                  timeout: 5_000,
                  title: m(msg("Image Markdown copied")),
                  description: m(msg("Paste it where the image belongs.")),
                  actionProps: undefined,
                  data: {},
                }
              : { description: m(msg("Couldn't copy the image Markdown.")) },
          ),
        () =>
          toastManager.update(toast, { description: m(msg("Couldn't copy the image Markdown.")) }),
      );
    },
  };
  // Insert stays offered while the document has a Rendered view; Copy Markdown always is.
  const choices = (): Pick<
    ToastManagerAddOptions<ThreadToastData>,
    "description" | "actionProps" | "data"
  > => {
    if (!placement.renderedOpen())
      return {
        description: m(msg("Copy its Markdown and paste it where the image belongs.")),
        actionProps: copy,
        data: {},
      };
    return {
      description: placement.canInsert()
        ? m(msg("Insert it at the caret in rendered markdown, or copy its Markdown."))
        : m(msg("Show rendered markdown first, then insert it, or copy its Markdown.")),
      actionProps: {
        children: m(msg("Insert")),
        onClick: () => {
          if (placement.insert()) toastManager.close(toast);
          else toastManager.update(toast, choices());
        },
      },
      data: { secondaryActionProps: copy },
    };
  };
  const toast = toastManager.add({
    type: "warning",
    title: m(msg("Image uploaded but not placed")),
    // The image is in no document yet: the toast stays until the writer chooses or closes it.
    timeout: 0,
    ...choices(),
  });
}
