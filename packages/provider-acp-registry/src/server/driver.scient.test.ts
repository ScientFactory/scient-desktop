import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { checkAcpRegistryProviderStatus } from "./driver.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const identity = {
  instanceId: ProviderInstanceId.make("acpRegistry_test"),
  displayName: "Test ACP",
  accentColor: undefined,
  continuationKey: "acpRegistry:instance:acpRegistry_test",
};

function catalogWithInspection(
  inspection: AcpRegistrySupport.AcpRegistryInspection,
): AcpRegistrySupport.AcpRegistryCatalog["Service"] {
  return {
    search: () => Effect.die("unused search"),
    prepare: () => Effect.die("unused prepare"),
    refreshIndex: () => Effect.succeed(false),
    invalidateIndex: () => Effect.void,
    inspect: () => Effect.succeed(inspection),
    resolve: () => Effect.die("unused resolve"),
    uninstallManagedBinary: () => Effect.die("unused uninstall"),
  };
}

describe("checkAcpRegistryProviderStatus (Scient)", () => {
  it.effect.each(
    (["npx", "uvx", "binary"] as const).map((distribution) => ({
      caseTitle: `does not probe or install an unprepared ${distribution} agent during refresh`,
      distribution,
    })),
  )("$caseTitle", ({ distribution }) =>
    Effect.gen(function* () {
      const snapshot = yield* checkAcpRegistryProviderStatus(
        {
          ...identity,
          settings: decodeSettings({ agentId: "test-agent" }),
          cwd: "/workspace",
          environment: { PATH: "/provider/bin" },
        },
        () => Effect.die("An unprepared refresh must not start a native probe or resolve/install"),
      ).pipe(
        Effect.provideService(
          AcpRegistrySupport.AcpRegistryCatalog,
          catalogWithInspection({
            status: "unprepared",
            agentId: "test-agent",
            version: "1.0.0",
            distribution,
          }),
        ),
      );
      expect(snapshot.installed).toBe(false);
      expect(snapshot.status).toBe("warning");
    }),
  );
});
