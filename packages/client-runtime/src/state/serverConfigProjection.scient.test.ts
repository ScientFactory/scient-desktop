import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { expect, it } from "vite-plus/test";

import { applyServerConfigProjection } from "./serverConfigProjection.ts";

it("keeps reset activity current even when usage sources stay empty", () => {
  const initial = applyServerConfigProjection(Option.none(), {
    version: 1,
    type: "snapshot",
    config: {
      environment: { capabilities: {} },
      providers: [],
      settings: DEFAULT_SERVER_SETTINGS,
    } as unknown as ServerConfig,
  });
  const update = (resetActivity?: ServerConfig["resetActivity"]) =>
    ({
      version: 1,
      type: "usageLimitSourcesUpdated",
      payload: { sources: [], resetActivity },
    }) as const;
  const reset = { provider: "Codex", at: 123, outcome: "reset" } as const;
  const changed = applyServerConfigProjection(initial, update([reset]));
  expect(Option.getOrThrow(changed).config.resetActivity).toEqual([reset]);
  expect(applyServerConfigProjection(changed, update([{ ...reset }]))).toBe(changed);
  const cleared = applyServerConfigProjection(changed, update());
  expect(Option.getOrThrow(cleared).config).toStrictEqual(Option.getOrThrow(initial).config);
});
