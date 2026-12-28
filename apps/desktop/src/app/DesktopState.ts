import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";

import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";

/** Startup health of the primary local backend, read by the startup recovery window. */
export type PrimaryBackendStartup =
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Ready" }
  | ({ readonly _tag: "Failing" } & BackendStartupFailure);

export class DesktopState extends Context.Service<
  DesktopState,
  {
    readonly backendReady: Ref.Ref<boolean>;
    readonly quitting: Ref.Ref<boolean>;
    // A plain quit destroyed every window and waits on shutdown; no restart or install owns the exit.
    readonly quitClosedWindows: Ref.Ref<boolean>;
    // SCIENT-FORK: installed at IPC setup, before the app can accept updates.
    readonly updateOnQuit: Ref.Ref<
      (
        confirmed: boolean,
      ) => Effect.Effect<"proceed" | "handled" | "cancel" | "confirm" | "unsaved">
    >;
    // SCIENT-FORK: running with no window by the person's choice; opens none on its own.
    readonly background: Ref.Ref<boolean>;
    // SCIENT-FORK: background running as this process applies it, fixed at its first read.
    readonly backgroundRunningInEffect: Ref.Ref<boolean | undefined>;
    // Set by DesktopUpdates.configure, which runs before the first backend start.
    readonly canInstallUpdates: Ref.Ref<boolean>;
    /** True only while background running is on and a tray icon exists. */
    readonly closeToTray: Ref.Ref<boolean>;
    /** Set by DesktopTray, which depends on the window that runs this before it hides on Linux. */
    readonly restoreTrayIcon: Ref.Ref<Effect.Effect<void>>;
    readonly primaryBackendStartup: SubscriptionRef.SubscriptionRef<PrimaryBackendStartup>;
    readonly databaseMigrationProgress: Ref.Ref<DatabaseMigrationProgress | null>;
  }
>()("@t3tools/desktop/app/DesktopState") {}

const make = Effect.all({
  backendReady: Ref.make(false),
  quitting: Ref.make(false),
  quitClosedWindows: Ref.make(false),
  // SCIENT-FORK:START — before setup, Quit proceeds normally.
  updateOnQuit: Ref.make<
    (confirmed: boolean) => Effect.Effect<"proceed" | "handled" | "cancel" | "confirm" | "unsaved">
  >(() => Effect.succeed("proceed")),
  // SCIENT-FORK:END
  // SCIENT-FORK: running with no window by the person's choice.
  background: Ref.make(false),
  backgroundRunningInEffect: Ref.make<boolean | undefined>(undefined),
  canInstallUpdates: Ref.make(false),
  closeToTray: Ref.make(false),
  restoreTrayIcon: Ref.make<Effect.Effect<void>>(Effect.void),
  primaryBackendStartup: SubscriptionRef.make<PrimaryBackendStartup>({ _tag: "Starting" }),
  databaseMigrationProgress: Ref.make<DatabaseMigrationProgress | null>(null),
});

export const layer = Layer.effect(DesktopState, make);
