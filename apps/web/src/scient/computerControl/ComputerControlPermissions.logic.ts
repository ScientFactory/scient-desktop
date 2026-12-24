import type { ToolHostPermission } from "@t3tools/contracts/orchestrationV2";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export const COMPUTER_CONTROL_PERMISSIONS: ReadonlyArray<ToolHostPermission> = [
  "accessibility",
  "screen-recording",
];

export const COMPUTER_CONTROL_PERMISSION_COPY: Record<
  ToolHostPermission,
  { title: string | Msg; description: string }
> = {
  "screen-recording": {
    title: msg({ context: "macOS privacy setting name" })`Screen & System Audio Recording`,
    description: msg("Lets the agent see the windows it works in."),
  },
  accessibility: {
    title: msg({ context: "macOS privacy setting name" })`Accessibility`,
    description: msg("Lets the agent read controls, click and type."),
  },
};

/**
 * macOS 15+ splits the pane; a switch in the audio-only list leaves screen access off. macOS then
 * offers Quit & Reopen, but Scient sees the grant without a restart.
 */
const SCREEN_LIST_HINT = msg(
  "Use the top list, Screen & System Audio Recording. If macOS asks to restart, choose Later.",
);

export const computerControlPermissionDescription = (
  permission: ToolHostPermission,
  state: { readonly granted: boolean; readonly requested: boolean },
  resolve: MessageResolver,
): string => {
  const base = resolve(COMPUTER_CONTROL_PERMISSION_COPY[permission].description);
  if (state.granted || !state.requested || permission !== "screen-recording") return base;
  return resolve(SCREEN_LIST_HINT);
};
