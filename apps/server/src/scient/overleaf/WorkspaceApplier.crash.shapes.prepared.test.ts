// @effect-diagnostics nodeBuiltinImport:off
// Linux and macOS: multi-step shapes killed at prepared, after an earlier step was published.
import { describe, it } from "@effect/vitest";

import { privateFoldersAndIdentityHost } from "../workspace/fileExchange.testkit.ts";
import { recoversStepShape, stepShapeCases } from "./WorkspaceApplier.crash.testkit.ts";

const hasPrivateFoldersAndIdentity = await privateFoldersAndIdentityHost();

describe.skipIf(!hasPrivateFoldersAndIdentity)(
  "WorkspaceApplier step shapes after real process death",
  () => {
    it.live.each(stepShapeCases("prepared").filter((shape) => shape.occurrence > 1))(
      "recovers $name killed at $point, guard changed: $changed",
      recoversStepShape,
    );
  },
);
