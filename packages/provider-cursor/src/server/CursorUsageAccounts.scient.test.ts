import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CursorAccountReader from "./CursorAccountReader.ts";
import * as CursorUsageAccounts from "./CursorUsageAccounts.ts";

it.effect("names the provider Grok Build when an account read crashes", () =>
  Effect.gen(function* () {
    const accounts = yield* CursorUsageAccounts.CursorUsageAccounts;
    const scans = yield* accounts.scan({
      instances: [
        {
          instanceId: ProviderInstanceId.make("cursor"),
          environment: { CURSOR_API_KEY: "test-key" },
        },
      ],
      windowStartMs: 0,
      retentionCutoffMs: 0,
      awaitRefresh: true,
    });
    assert.deepStrictEqual(
      scans.map((scan) => scan.message),
      ["Grok Build account usage could not be read."],
    );
  }).pipe(
    Effect.provide(
      CursorUsageAccounts.layer.pipe(
        Layer.provide(
          Layer.succeed(CursorAccountReader.CursorAccountReader, {
            read: () => Effect.die("reader crashed"),
          }),
        ),
        Layer.provide(TestProviderHost.layer()),
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
