import { describe, expect, it } from "@effect/vitest";

import {
  antigravityClientInfo,
  antigravitySessionMeta,
  isQualifiedAntigravityRelease,
} from "./AntigravityAcpSupport.ts";

// Scient keeps qualified 1.4.5 runtimes (T3 refuses below 1.5), so each release
// decides the workflow filter, native system append and the client name sent.
describe("Antigravity release gates", () => {
  it.each([
    { version: "1.4.1", filter: false, native: false, ownName: false, advertisedAppend: false },
    { version: "1.4.5", filter: true, native: true, ownName: false, advertisedAppend: false },
    { version: "1.5.0", filter: false, native: false, ownName: false, advertisedAppend: false },
    { version: "1.5.1", filter: false, native: false, ownName: true, advertisedAppend: false },
    { version: "1.5.7", filter: false, native: false, ownName: true, advertisedAppend: true },
    { version: undefined, filter: false, native: false, ownName: false, advertisedAppend: false },
  ])(
    "$version: workflow filter $filter, qualified reads $native, advertised system append $advertisedAppend, own client name $ownName",
    ({ version, filter, native, ownName, advertisedAppend }) => {
      const initialize = {
        protocolVersion: 1,
        ...(advertisedAppend
          ? { agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } }
          : {}),
        ...(version === undefined ? {} : { agentInfo: { name: "antigravity-acp", version } }),
      };
      // Helpers send no append, so only the workflow filter can apply.
      expect(antigravitySessionMeta(initialize)).toEqual(
        filter ? { antigravity: { disabledTools: ["run_workflow"] } } : undefined,
      );
      const antigravity = {
        ...(filter ? { disabledTools: ["run_workflow"] } : {}),
        ...(native || advertisedAppend
          ? { systemPrompt: { append: "<pull_request_linking/>" } }
          : {}),
      };
      expect(antigravitySessionMeta(initialize, "<pull_request_linking/>")).toEqual(
        filter || native || advertisedAppend ? { antigravity } : undefined,
      );
      expect(isQualifiedAntigravityRelease(version)).toBe(native);
      expect(antigravityClientInfo(version).name).toBe(ownName ? "scient" : "zed");
    },
  );
});
