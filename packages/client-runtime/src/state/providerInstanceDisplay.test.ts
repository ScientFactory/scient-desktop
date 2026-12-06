import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { shouldShowInstanceBadge } from "./providerInstanceDisplay.ts";

const codex = ProviderDriverKind.make("codex");

describe("shouldShowInstanceBadge", () => {
  // SCIENT-FORK:START
  it("does not count a disabled account as another selectable instance", () => {
    const entry = { driverKind: codex, enabled: true };
    const disabled = { driverKind: codex, enabled: false };
    expect(shouldShowInstanceBadge(entry, [entry, disabled])).toBe(false);
    expect(shouldShowInstanceBadge(entry, [entry, { ...disabled, enabled: true }])).toBe(true);
  });
  // SCIENT-FORK:END
});
