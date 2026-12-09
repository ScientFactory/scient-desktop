import { assert, it } from "@effect/vitest";
import {
  MACOS_MANAGED_PREFERENCES_PATH,
  WINDOWS_POLICY_KEY,
} from "@t3tools/shared/managedPolicyFile";

import { MACOS_POLICY_DOMAIN, macosProfile, windowsAdml, windowsAdmx } from "./policyTemplates.ts";

// A template that writes anywhere else installs a policy the reader never sees.
it("writes the registry key and preference domain the policy reader reads", () => {
  const admx = windowsAdmx();
  assert.include(admx, ` key="${WINDOWS_POLICY_KEY.slice("HKLM\\".length)}"`);
  assert.notMatch(`${admx}${windowsAdml()}`, /T3|t3code/);

  assert.equal(
    MACOS_MANAGED_PREFERENCES_PATH,
    `/Library/Managed Preferences/${MACOS_POLICY_DOMAIN}.plist`,
  );
  const profile = macosProfile(
    { schemaVersion: 1, organization: "Example Corp" },
    { profile: "profile-uuid", payload: "payload-uuid" },
  );
  assert.equal(profile._tag, "Valid");
  if (profile._tag === "Valid") {
    assert.include(profile.profile, `<string>${MACOS_POLICY_DOMAIN}</string>`);
    assert.notMatch(profile.profile, /T3|t3code/);
  }
});
