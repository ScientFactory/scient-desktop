/**
 * On the Chrome Web Store's own pages: what its "Add to Chrome" button asks of the browser, which
 * is Chrome's private store API. Runs in the page's preload; the answers come from `ipc.ts`.
 * The surface follows electron-chrome-web-store (MIT, Samuel Maddock).
 */
import type { IpcRenderer } from "electron";

import { BROWSER_EXTENSIONS_STORE_CHANNEL } from "../../ipc/channels.ts";

export const STORE_ORIGIN = "https://chromewebstore.google.com";

type Callback<A> = ((result: A) => void) | undefined;
type Listener = (value: unknown) => void;

const ExtensionInstallStatus = {
  BLACKLISTED: "blacklisted",
  BLOCKED_BY_POLICY: "blocked_by_policy",
  CAN_REQUEST: "can_request",
  CORRUPTED: "corrupted",
  CUSTODIAN_APPROVAL_REQUIRED: "custodian_approval_required",
  CUSTODIAN_APPROVAL_REQUIRED_FOR_INSTALLATION: "custodian_approval_required_for_installation",
  DEPRECATED_MANIFEST_VERSION: "deprecated_manifest_version",
  DISABLED: "disabled",
  ENABLED: "enabled",
  FORCE_INSTALLED: "force_installed",
  INSTALLABLE: "installable",
  REQUEST_PENDING: "request_pending",
  TERMINATED: "terminated",
};
const MV2DeprecationStatus = {
  INACTIVE: "inactive",
  SOFT_DISABLE: "soft_disable",
  WARNING: "warning",
};
const Result = {
  ALREADY_INSTALLED: "already_installed",
  BLACKLISTED: "blacklisted",
  BLOCKED_BY_POLICY: "blocked_by_policy",
  BLOCKED_FOR_CHILD_ACCOUNT: "blocked_for_child_account",
  FEATURE_DISABLED: "feature_disabled",
  ICON_ERROR: "icon_error",
  INSTALL_ERROR: "install_error",
  INSTALL_IN_PROGRESS: "install_in_progress",
  INVALID_ICON_URL: "invalid_icon_url",
  INVALID_ID: "invalid_id",
  LAUNCH_IN_PROGRESS: "launch_in_progress",
  MANIFEST_ERROR: "manifest_error",
  MISSING_DEPENDENCIES: "missing_dependencies",
  SUCCESS: "success",
  UNKNOWN_ERROR: "unknown_error",
  UNSUPPORTED_EXTENSION_TYPE: "unsupported_extension_type",
  USER_CANCELLED: "user_cancelled",
  USER_GESTURE_REQUIRED: "user_gesture_required",
};
const WebGlStatus = { WEBGL_ALLOWED: "webgl_allowed", WEBGL_BLOCKED: "webgl_blocked" };

/** The store's API as the page's own `chrome` gets it. Every call answers by callback and promise. */
export function makeStorePageApi(ipc: Pick<IpcRenderer, "invoke">, chromeVersion: string) {
  const ask = (action: string, input: object = {}): Promise<unknown> =>
    ipc.invoke(BROWSER_EXTENSIONS_STORE_CHANNEL, { action, ...input });
  const answer = async <A>(result: A | Promise<A>, callback: Callback<A>) => {
    const value = await result;
    callback?.(value);
    return value;
  };
  const fixed =
    <A>(value: A) =>
    (...given: unknown[]) =>
      answer(value, given.find((each) => typeof each === "function") as Callback<A>);
  const listeners = { added: new Set<Listener>(), removed: new Set<Listener>() };
  const event = (heard: Set<Listener>) => ({
    addListener: (listener: Listener) => void heard.add(listener),
    removeListener: (listener: Listener) => void heard.delete(listener),
  });

  const webstorePrivate = {
    ExtensionInstallStatus,
    MV2DeprecationStatus,
    Result,
    WebGlStatus,
    /** The press of "Add to Chrome": Scient adds the extension to the tab's profile. */
    beginInstallWithManifest3: (details: { id?: unknown }, callback: Callback<string>) =>
      answer(
        ask("add", { id: details?.id }).then((added) => {
          if (!added) return Result.INSTALL_ERROR;
          for (const listener of listeners.added) listener(added);
          return Result.SUCCESS;
        }),
        callback,
      ),
    completeInstall: (_id: string, callback: Callback<string>) => answer(Result.SUCCESS, callback),
    install: fixed(Result.SUCCESS),
    getExtensionStatus: (id: string, manifest: string, callback: Callback<unknown>) =>
      answer(ask("status", { id, manifest }), callback),
    getFullChromeVersion: fixed({ version_number: chromeVersion }),
    getMV2DeprecationStatus: fixed(MV2DeprecationStatus.SOFT_DISABLE),
    getWebGLStatus: fixed(WebGlStatus.WEBGL_ALLOWED),
    getReferrerChain: fixed("EgIIAA=="),
    getBrowserLogin: fixed(""),
    getStoreLogin: fixed(""),
    setStoreLogin: fixed(true),
    enableAppLauncher: fixed(true),
    getIsLauncherEnabled: fixed(true),
    isInIncognitoMode: fixed(false),
    isPendingCustodianApproval: fixed(false),
  };
  const management = {
    onInstalled: event(listeners.added),
    onUninstalled: event(listeners.removed),
    getAll: (callback: Callback<unknown>) => answer(ask("added"), callback),
    setEnabled: (id: string, on: boolean, callback: Callback<unknown>) =>
      answer(
        ask("set", { id, on }).then(() => undefined),
        callback,
      ),
    uninstall: (id: string, ...rest: unknown[]) =>
      answer(
        ask("remove", { id }).then((removed) => {
          if (removed) for (const listener of listeners.removed) listener(id);
        }),
        rest.find((each) => typeof each === "function") as Callback<void>,
      ),
  };
  const runtime = { lastError: null, getManifest: () => ({}) };
  return { webstorePrivate, management, runtime };
}

/** A person's extension as `chrome.management` describes it to the store's page. */
export const storePageInfo = (extension: {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly on: boolean;
}) => ({
  id: extension.id,
  name: extension.name,
  shortName: extension.name,
  version: extension.version,
  enabled: extension.on,
  description: "",
  homepageUrl: "",
  hostPermissions: [],
  permissions: [],
  icons: [],
  installType: "normal",
  isApp: false,
  mayDisable: true,
  offlineEnabled: false,
  optionsUrl: "",
  type: "extension",
  updateUrl: "",
});
