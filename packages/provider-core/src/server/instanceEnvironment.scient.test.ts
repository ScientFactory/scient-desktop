import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { mergeProviderInstanceEnvironment } from "./instanceEnvironment.ts";

it.effect("finds an inherited variable however it was written on Windows", () =>
  Effect.gen(function* () {
    const merge = (platform: NodeJS.Platform) =>
      mergeProviderInstanceEnvironment([{ name: "Lab_Mode", value: "on", sensitive: false }], {
        claude_config_dir: "D:\\claude",
        no_proxy: "corp.internal",
      }).pipe(Effect.provideService(HostProcess.Platform, platform));
    expect(yield* merge("win32")).toEqual({
      CLAUDE_CONFIG_DIR: "D:\\claude",
      LAB_MODE: "on",
      no_proxy: "corp.internal",
    });
    expect(yield* merge("linux")).toEqual({
      claude_config_dir: "D:\\claude",
      Lab_Mode: "on",
      no_proxy: "corp.internal",
    });
  }),
);
