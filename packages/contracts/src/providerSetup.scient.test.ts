import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ProviderAuthState } from "./providerSetup.ts";

const decodeState = Schema.decodeUnknownSync(ProviderAuthState);

describe("provider auth state", () => {
  it("preserves an explicit unverified native completion without changing older messages", () => {
    const state = {
      instanceId: "muse",
      phase: "succeeded",
      flowId: "native-flow",
      authorizationUrl: null,
      expiresAt: null,
      message: "Native setup finished.",
    };
    expect(decodeState({ ...state, accountVerified: false })).toEqual({
      ...state,
      accountVerified: false,
    });
    expect(decodeState(state)).toEqual(state);
  });
});
