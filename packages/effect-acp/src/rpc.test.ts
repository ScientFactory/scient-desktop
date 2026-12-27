import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CompatAgentRpcs } from "./rpc.ts";

/**
 * Droid may omit/null configOptions to defer inventory to an async update; this differs from an
 * authoritative empty list. Keep tolerance in the handwritten codec so regeneration cannot silently
 * erase it or clear observed state.
 */
describe("LenientSetSessionConfigOptionResponse", () => {
  it.effect("uses the lenient codec in the production compatibility registration", () =>
    Effect.gen(function* () {
      const rpc = CompatAgentRpcs.requests.get("session/set_config_option");
      expect(rpc).toBeDefined();
      if (!rpc) return;
      const decode = Schema.decodeUnknownEffect(rpc.successSchema);
      expect(yield* decode({})).toEqual({});
      expect(yield* decode({ configOptions: null })).toEqual({ configOptions: null });
      expect(yield* decode({ configOptions: [] })).toEqual({ configOptions: [] });
      for (const key of ["id", "configId"] as const) {
        const option = {
          [key]: "native-mode",
          type: "select",
          name: "Mode",
          currentValue: "supervised",
          options: [{ value: "supervised", name: "Supervised" }],
        };
        expect(yield* decode({ configOptions: [option] })).toEqual({ configOptions: [option] });
      }
      yield* Effect.flip(decode({ configOptions: "invalid" }));
      yield* Effect.flip(decode({ configOptions: [{ type: "select", name: "missing-id" }] }));
    }),
  );
});
