import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

// The server, never an RPC caller, selects this thread for a setup trial.
export const HUJI_TRIAL_THREAD = ThreadId.make("scient-huji-setup");
export const isHujiTrial = (threadId: string, profileId?: string) =>
  threadId === HUJI_TRIAL_THREAD && profileId === INCOGNITO_BROWSER_PROFILE_ID;
