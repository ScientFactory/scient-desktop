import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext } from "react";

/** Only assistant responses expose citation actions, never arbitrary document previews. */
export const AssistantCitationContext = createContext<
  (ScopedThreadRef & { messageId: MessageId }) | null
>(null);
