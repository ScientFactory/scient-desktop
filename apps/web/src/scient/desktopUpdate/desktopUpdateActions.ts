import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DesktopBridge } from "@t3tools/contracts";
import { getMessages, type M, type Msg, msg } from "gt-react";

import {
  getDesktopUpdateActionError,
  shouldToastDesktopUpdateActionResult,
} from "~/components/desktopUpdate.logic";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";

/** Checks for an app update as the sidebar pill does, toasting why a check could not run. */
export async function checkForDesktopUpdate(
  bridge: Pick<DesktopBridge, "checkForUpdate">,
  updatesDenial: string | undefined,
): Promise<void> {
  // The check starts at once; the catalog loads only for a toast.
  const toastError = async (description: (m: M) => string) => {
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not check for updates")),
        description: description(m),
      }),
    );
  };
  try {
    const result = await bridge.checkForUpdate();
    if (result.checked) return;
    await toastError(
      (m) =>
        updatesDenial ??
        result.state.message ??
        m(msg("Automatic updates are not available in this build.")),
    );
  } catch (error) {
    await toastError((m) => thrownErrorMessage(error, m) ?? m(msg("Update check failed.")));
  }
}

/**
 * Downloads the available app update as the sidebar pill's download does, toasting a failure.
 * Its own copy, so a provider view does not load the sidebar pill.
 */
export async function downloadLocalUpdate(
  bridge: Pick<DesktopBridge, "downloadUpdate">,
): Promise<boolean> {
  // The download starts at once; the catalog loads only for a toast.
  const toastError = async (title: Msg | string, description: (m: M) => string) => {
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({ type: "error", title: m(title), description: description(m) }),
    );
  };
  try {
    const result = await bridge.downloadUpdate();
    const actionError = shouldToastDesktopUpdateActionResult(result)
      ? getDesktopUpdateActionError(result)
      : null;
    if (actionError) await toastError(msg("Could not download update"), () => actionError);
    return result.completed;
  } catch (error) {
    await toastError(
      msg("Could not start update download"),
      (m) => thrownErrorMessage(error, m) ?? m(msg("An unexpected error occurred.")),
    );
    return false;
  }
}
