import type * as Electron from "electron";
import type * as NodeEvents from "node:events";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

const Receipt = Schema.Struct({ version: Schema.String, nativeUpdateUrl: Schema.String });
const decodeReceipt = Schema.decodeUnknownOption(Receipt);
type NativeUpdater = Pick<NodeEvents.EventEmitter, "on" | "removeListener"> &
  Pick<Electron.AutoUpdater, "checkForUpdates" | "quitAndInstall">;
type Receipt = typeof Receipt.Type;
interface Preparation {
  readonly receipt: Receipt;
  readonly promise: Promise<void>;
  status: "pending" | "ready" | "failed";
}

// SCIENT-FORK:START — reversible early staging is completely separate from Squirrel authorization.
// Staging never calls Electron.autoUpdater.checkForUpdates(), never arms install-on-quit, never
// overrides automaticUpdates=false, and never blocks supersession before explicit consent.
export interface StagedMacRelease {
  readonly version: string;
  readonly stagedAppPath: string;
  readonly zipPath: string;
  readonly verifiedAtMs: number;
}

export interface MacFastActivator {
  readonly canActivate: (staged: StagedMacRelease) => Promise<boolean>;
  /** Spawns detached native helper and initiates authorized quit. Returns false if helper could not launch. */
  readonly activate: (staged: StagedMacRelease, relaunch: boolean) => boolean;
}
// SCIENT-FORK:END

/** Electron's native preparation arms install-on-quit, so prepare is called only after consent. */
export class MacUpdatePreparation {
  readonly #native: NativeUpdater;
  #fastActivator: MacFastActivator | undefined;
  #fallbackProgressLauncher: ((version: string, relaunch: boolean) => void) | undefined;
  #receipt: Receipt | undefined;
  #preparation: Preparation | undefined;
  // SCIENT-FORK:START — reversible stage vs consented fast-activation authorization.
  #staged: StagedMacRelease | undefined;
  #authorizedFast: StagedMacRelease | undefined;
  // SCIENT-FORK:END

  constructor(native: NativeUpdater, fastActivator?: MacFastActivator) {
    this.#native = native;
    this.#fastActivator = fastActivator;
  }

  // SCIENT-FORK:START — attach or detach fast activator / fallback progress without discarding receipts.
  setFastActivator(fastActivator: MacFastActivator | undefined): void {
    this.#fastActivator = fastActivator;
  }

  setFallbackProgressLauncher(
    launcher: ((version: string, relaunch: boolean) => void) | undefined,
  ): void {
    this.#fallbackProgressLauncher = launcher;
  }
  // SCIENT-FORK:END

  get authorizedVersion(): string | null {
    if (this.#authorizedFast !== undefined) return this.#authorizedFast.version;
    return this.#preparation !== undefined && this.#preparation.status !== "failed"
      ? this.#preparation.receipt.version
      : null;
  }

  // SCIENT-FORK: authorization alone does not prove that Squirrel or fast activation can install on exit.
  get readyVersion(): string | null {
    if (this.#authorizedFast !== undefined) return this.#authorizedFast.version;
    return this.#preparation?.status === "ready" &&
      this.#receipt?.nativeUpdateUrl === this.#preparation.receipt.nativeUpdateUrl
      ? this.#preparation.receipt.version
      : null;
  }

  // SCIENT-FORK:START — reversibly staged version (does NOT arm quit install or block supersession).
  get stagedVersion(): string | null {
    return this.#staged?.version ?? null;
  }

  recordStaged(staged: StagedMacRelease): boolean {
    if (this.#preparation !== undefined && this.#preparation.status !== "failed") {
      if (this.#preparation.receipt.version !== staged.version) return false;
    }
    if (this.#authorizedFast !== undefined && this.#authorizedFast.version !== staged.version) {
      return false;
    }
    this.#staged = staged;
    return true;
  }

  clearStaged(): void {
    this.#staged = undefined;
  }

  /**
   * Disarms a consented fast-activation authorization if an automatic install aborts before
   * spawning the native helper, keeping any reversible stage intact without arming install-on-quit.
   */
  clearFastAuthorization(): void {
    this.#authorizedFast = undefined;
  }
  // SCIENT-FORK:END

  recordDownloaded(raw: unknown): void {
    const decoded = decodeReceipt(raw);
    if (Option.isNone(decoded) || !URL.canParse(decoded.value.nativeUpdateUrl)) {
      this.#receipt = undefined;
      return;
    }
    const receipt = decoded.value;
    const url = new URL(receipt.nativeUpdateUrl);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      !/^\/[a-f0-9]{128}\.zip$/.test(url.pathname) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      this.#receipt = undefined;
      return;
    }
    if (this.#preparation?.status !== "failed" && this.#preparation !== undefined) {
      if (this.#preparation.receipt.nativeUpdateUrl !== receipt.nativeUpdateUrl) return;
    }
    // SCIENT-FORK: a newer download before consent cleanly supersedes any older reversible stage.
    if (this.#staged !== undefined && this.#staged.version !== receipt.version) {
      this.#staged = undefined;
    }
    this.#receipt = receipt;
  }

  assertCanDownload(): void {
    if (
      this.#authorizedFast !== undefined ||
      (this.#preparation !== undefined && this.#preparation.status !== "failed")
    ) {
      throw new Error(
        "A native update was already authorized. Retry that update or restart Scient before downloading another release.",
      );
    }
    this.#receipt = undefined;
    this.#preparation = undefined;
    this.#staged = undefined;
  }

  prepare(expectedVersion: string): Promise<void> {
    // SCIENT-FORK:START — if reversibly staged & natively verified, authorize fast helper activation
    // after consent without invoking Squirrel's 30-120s re-extract/re-verify path.
    if (this.#authorizedFast !== undefined) {
      return this.#authorizedFast.version === expectedVersion
        ? Promise.resolve()
        : Promise.reject(new Error("Another native update is already authorized."));
    }
    const staged = this.#staged;
    if (staged !== undefined && staged.version === expectedVersion && this.#fastActivator) {
      return this.#fastActivator.canActivate(staged).then((canFast) => {
        if (canFast) {
          this.#authorizedFast = staged;
          return;
        }
        return this.#prepareWithSquirrel(expectedVersion);
      });
    }
    // SCIENT-FORK:END
    return this.#prepareWithSquirrel(expectedVersion);
  }

  #prepareWithSquirrel(expectedVersion: string): Promise<void> {
    const receipt = this.#receipt;
    if (receipt === undefined || receipt.version !== expectedVersion) {
      return Promise.reject(
        new Error(
          "The downloaded update has no matching native preparation receipt. Download it again.",
        ),
      );
    }
    const retained = this.#preparation;
    if (retained !== undefined && retained.status !== "failed") {
      if (retained.receipt.nativeUpdateUrl !== receipt.nativeUpdateUrl) {
        return Promise.reject(new Error("Another native update is already being prepared."));
      }
      return retained.promise;
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const preparation: Preparation = { receipt, promise, status: "pending" };
    this.#preparation = preparation;
    const cleanup = () => {
      this.#native.removeListener("update-downloaded", downloaded);
      this.#native.removeListener("error", failed);
      this.#native.removeListener("update-not-available", unavailable);
    };
    const failed = (error: unknown) => {
      if (preparation.status !== "pending") return;
      preparation.status = "failed";
      cleanup();
      reject(error);
    };
    const unavailable = () =>
      failed(new Error("The native updater did not prepare the authorized update."));
    const downloaded = (
      _event: Electron.Event,
      _notes: string,
      _name: string,
      _date: Date,
      updateURL: string,
    ) => {
      if (updateURL !== receipt.nativeUpdateUrl || this.#preparation !== preparation) return;
      preparation.status = "ready";
      cleanup();
      resolve();
    };
    this.#native.on("update-downloaded", downloaded);
    this.#native.on("error", failed);
    this.#native.on("update-not-available", unavailable);
    try {
      this.#native.checkForUpdates();
    } catch (error) {
      failed(error);
    }
    return promise;
  }

  // SCIENT-FORK: a prepared Squirrel update applies on exit without requesting a relaunch;
  // a fast-staged helper update spawns the detached helper and quits cleanly.
  quitAndInstall(expectedVersion: string, relaunch = true): void {
    if (this.#authorizedFast !== undefined) {
      if (this.#authorizedFast.version !== expectedVersion || !this.#fastActivator) {
        throw new Error("The authorized update is not natively ready to install.");
      }
      const started = this.#fastActivator.activate(this.#authorizedFast, relaunch);
      if (!started) {
        this.#authorizedFast = undefined;
        throw new Error("The native macOS update helper could not be launched.");
      }
      return;
    }
    const preparation = this.#preparation;
    if (
      preparation?.status !== "ready" ||
      preparation.receipt.version !== expectedVersion ||
      this.#receipt?.nativeUpdateUrl !== preparation.receipt.nativeUpdateUrl
    ) {
      throw new Error("The authorized update is not natively ready to install.");
    }
    // SCIENT-FORK: normal quit continues through DesktopLifecycle; visible Squirrel fallback
    // spawns the detached native progress helper before Electron exits.
    this.#fallbackProgressLauncher?.(expectedVersion, relaunch);
    if (relaunch) {
      this.#native.quitAndInstall();
    }
  }
}
