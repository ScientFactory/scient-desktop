import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { profileChoices, ScientPersonalizationProfileSchema } from "./model";

const now = "2026-08-23T10:00:00.000Z";
const decodePersonalizationProfile = Schema.decodeUnknownSync(ScientPersonalizationProfileSchema);

describe("Scient onboarding storage schemas", () => {
  it("keeps legacy selections and respects clearing a multi-select", () => {
    const old = decodePersonalizationProfile({
      schemaVersion: 1,
      workKinds: [],
      fieldOrTopic: "",
      updatedAt: now,
      field: "medicine",
      role: "student",
    });
    expect(profileChoices(old)).toEqual({ fields: ["medicine"], roles: ["student"] });
    expect(profileChoices({ ...old, fields: [], roles: [] })).toEqual({ fields: [], roles: [] });
    const current = decodePersonalizationProfile({
      ...old,
      fields: ["medicine", "biology"],
      roles: ["student", "industry"],
    });
    expect(profileChoices(current)).toEqual({
      fields: ["medicine", "biology"],
      roles: ["student", "industry"],
    });
  });
  it("still reads a profile saved before field and role were asked", () => {
    expect(
      decodePersonalizationProfile({
        schemaVersion: 1,
        workKinds: ["scientific"],
        fieldOrTopic: "",
        updatedAt: now,
      }),
    ).not.toHaveProperty("field");
    expect(
      decodePersonalizationProfile({
        schemaVersion: 1,
        workKinds: [],
        fieldOrTopic: "",
        updatedAt: now,
        field: "physics",
        role: "phd-student",
        askedAt: now,
      }),
    ).toMatchObject({ field: "physics", role: "phd-student" });
  });
});
