import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import type { ServerSettingsPatch } from "./settings.ts";

const payload = WsRpcGroup.requests.get(WS_METHODS.serverUpdateSettings)!.payloadSchema;
const encode = Schema.encodeSync(payload);
const decode = Schema.decodeUnknownSync(payload);
const legacyError = "The legacy providers patch is accepted from older clients only.";

describe("server.updateSettings payload encoding", () => {
  const ordinaryPatches = [
    ["empty patch", {}],
    [
      "model visibility",
      {
        setModelsHidden: [
          { provider: ProviderInstanceId.make("pi_remote"), model: "synthetic", hidden: true },
        ],
      },
    ],
  ] as const satisfies ReadonlyArray<readonly [string, ServerSettingsPatch]>;

  it("accepts an older client's curated seed and drops it", () => {
    const change = { provider: ProviderInstanceId.make("pi_remote"), model: "m", hidden: false };
    const seed = { hiddenModels: ["unsaved-hidden"], modelOrder: ["first"] };
    expect(
      decode({
        patch: {
          setModelsHidden: [{ ...change, initialPreferences: seed }],
          setProviderModelOrder: {
            provider: change.provider,
            modelOrder: [],
            initialPreferences: seed,
          },
        },
      }),
    ).toEqual({
      patch: {
        setModelsHidden: [change],
        setProviderModelOrder: { provider: change.provider, modelOrder: [] },
      },
    });
  });

  it.each(ordinaryPatches)("encodes %s without the legacy providers field", (_name, patch) => {
    const request = { patch };
    expect(encode(request)).toEqual(request);
    expect(encode(decode(request))).toEqual(request);
    expect(encode(request)).not.toHaveProperty("patch.providers");
  });

  it("decodes a provider setting from older clients but refuses to encode it", () => {
    const request = { patch: { providers: { codex: { enabled: false } } } };
    const decoded = decode(request);
    expect(decoded).toEqual(request);
    expect(() => encode(decoded)).toThrow(legacyError);
  });
});
