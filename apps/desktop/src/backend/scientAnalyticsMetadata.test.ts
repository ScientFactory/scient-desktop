import { describe, expect, it } from "@effect/vitest";
import { scientAnalyticsMetadata } from "./scientAnalyticsMetadata.ts";

describe("Scient release metadata", () => {
  it("honors explicit opt-in for isolated QA and an operator's release kill switch", () => {
    const release = { appVersion: "0.6.8", isPackaged: true, isDevelopment: false };
    expect(
      scientAnalyticsMetadata(release, { SCIENT_ANALYTICS_ENABLED: "false" })
        .SCIENT_ANALYTICS_ENABLED,
    ).toBe("false");
    expect(
      scientAnalyticsMetadata(release, { SCIENT_ANALYTICS_ENABLED: "invalid" })
        .SCIENT_ANALYTICS_ENABLED,
    ).toBe("false");
    expect(
      scientAnalyticsMetadata(
        { ...release, isDevelopment: true },
        { SCIENT_ANALYTICS_ENABLED: "true" },
      ).SCIENT_ANALYTICS_ENABLED,
    ).toBe("true");
  });
  const packagedEnabled = (env: Record<string, string>) =>
    scientAnalyticsMetadata({ appVersion: "0.6.8", isPackaged: true, isDevelopment: false }, env)
      .SCIENT_ANALYTICS_ENABLED;
  it("keeps a CI runner's packaged default off while still honoring explicit opt-in", () => {
    expect(packagedEnabled({ CI: "true" })).toBe("false");
    expect(packagedEnabled({ CI: "false" })).toBe("true");
    expect(packagedEnabled({ CI: "true", SCIENT_ANALYTICS_ENABLED: "true" })).toBe("true");
  });
  it("lets DO_NOT_TRACK switch analytics off over the default and every opt-in", () => {
    expect(packagedEnabled({ DO_NOT_TRACK: "1" })).toBe("false");
    expect(packagedEnabled({ DO_NOT_TRACK: "0" })).toBe("true");
    expect(packagedEnabled({ DO_NOT_TRACK: "true", SCIENT_ANALYTICS_ENABLED: "true" })).toBe(
      "false",
    );
    expect(
      packagedEnabled({ CI: "true", DO_NOT_TRACK: "1", SCIENT_ANALYTICS_ENABLED: "true" }),
    ).toBe("false");
  });
});
