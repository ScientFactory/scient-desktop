import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import { scientAnalyticsMetadata } from "./scientAnalyticsMetadata.ts";

/** The desktop journal and feedback must honor the same launch settings and managed policy. */
export const desktopAnalyticsSettings = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const metadata = scientAnalyticsMetadata(environment, yield* HostProcess.Environment);
  const telemetryAllowed = yield* (yield* DesktopManagedPolicy.DesktopManagedPolicy).read.pipe(
    Effect.map((found) => found?.document?.limits?.telemetry !== false),
    Effect.orElseSucceed(() => false),
  );
  return {
    enabled: metadata.SCIENT_ANALYTICS_ENABLED === "true" && telemetryAllowed,
    metadata,
  };
});
