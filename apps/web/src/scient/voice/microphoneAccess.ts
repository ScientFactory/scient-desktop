import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages.ts";
import { getVoiceBridge } from "./voiceClient.ts";

export function describeMicrophoneAccessRefusal(
  access: "denied" | "restricted",
  platform: string | undefined,
  m: MessageResolver,
): string {
  if (platform === "win32") {
    return m(
      msg(
        "Microphone access is off. In Windows Settings > Privacy & security > Microphone, turn on microphone access and access for desktop apps, then try again.",
      ),
    );
  }
  return access === "restricted"
    ? m(
        msg(
          "Microphone access is restricted by this Mac. Check parental controls or contact your administrator.",
        ),
      )
    : m(msg("Microphone access is off. Enable Scient in System Settings, then restart Scient."));
}

/**
 * The desktop app asks the system for the microphone before capture, so the system prompt
 * appears once and a refusal points to system settings instead of a retry.
 */
export async function requestDesktopMicrophonePermission(): Promise<{
  granted: boolean;
  canAskAgain: boolean;
}> {
  const access = await getVoiceBridge()
    ?.requestMicrophoneAccess?.()
    .catch(() => "unavailable" as const);
  return access === "denied" || access === "restricted"
    ? { granted: false, canAskAgain: false }
    : { granted: true, canAskAgain: true };
}
