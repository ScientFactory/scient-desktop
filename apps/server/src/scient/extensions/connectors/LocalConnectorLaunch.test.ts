import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { programUnavailable } from "./LocalConnectorLaunch.ts";

it.effect("says a missing program is missing, whatever its name", () =>
  Effect.gen(function* () {
    for (const command of ["constructor", "toString", "__proto__"]) {
      expect(yield* programUnavailable({ runtime: "system", command }), command).toBe(
        `Scient could not find ${command} on this computer. Install it or give its full path.`,
      );
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
