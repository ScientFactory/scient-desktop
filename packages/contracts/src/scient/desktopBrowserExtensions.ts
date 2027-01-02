/** A browser extension's toolbar button, as one tab shows it. */
export interface DesktopBrowserExtensionAction {
  readonly title?: string;
  /** A PNG data URL. */
  readonly icon?: string;
  readonly badge?: string;
  readonly badgeColor?: string;
}

export interface DesktopBrowserExtension {
  readonly id: string;
  readonly name: string;
  readonly status: "absent" | "off" | "on";
  /** It is on but did not start. */
  readonly failed?: boolean;
  readonly action?: DesktopBrowserExtensionAction;
}

interface BrowserExtensionProfile {
  readonly environmentId: string;
  readonly profileId: string;
}

/** Scient: Chrome extensions in the desktop browser, per browser profile. */
export interface DesktopBrowserExtensionsBridge {
  /** `tabId` picks whose toolbar buttons to describe. Empty where extensions can't run. */
  readonly list: (
    input: BrowserExtensionProfile & { readonly tabId?: string },
  ) => Promise<ReadonlyArray<DesktopBrowserExtension>>;
  /** Resolves whether the change took. */
  readonly set: (
    input: BrowserExtensionProfile & {
      readonly id: string;
      readonly status: "absent" | "off" | "on";
    },
  ) => Promise<boolean>;
  /** Reloads every open page of the profile, in every window. */
  readonly reloadPages: (input: BrowserExtensionProfile) => Promise<void>;
  /** Opens or closes the extension's popup under `anchor`, in the window's own pixels. */
  readonly press: (input: {
    readonly tabId: string;
    readonly id: string;
    readonly anchor: { x: number; y: number; width: number; height: number };
  }) => Promise<void>;
  readonly onChange: (listener: () => void) => () => void;
}
