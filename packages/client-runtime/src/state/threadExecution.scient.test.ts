import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId, ProviderSessionId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { notificationChildThreadId } from "./threadExecution.ts";

it("keeps a provider-initiated notification on its own thread", () => {
  expect(
    notificationChildThreadId({
      kind: "provider_work",
      workId: "extension-work-1",
      providerThreadId: ProviderThreadId.make("native-thread:work"),
      providerSessionId: ProviderSessionId.make("session:work"),
      modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "fixture-model" },
      runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
    }),
  ).toBeUndefined();
});
