import { msg, T } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/** The departure hold for a file whose save failed and whose notice has no working choice. */
export function failedSaveHoldCopy(m: MessageResolver) {
  return {
    title: m(msg("Couldn’t save")),
    description: <T>Your changes are still here.</T>,
  };
}
