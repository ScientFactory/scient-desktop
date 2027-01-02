import type { DesktopBrowserExtension } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { observeResize } from "~/lib/observeResize";

const NONE: ReadonlyArray<DesktopBrowserExtension> = [];

/** The profile's extensions as this tab sees them, kept current with the desktop app. */
export function useBrowserExtensions(options: {
  readonly environmentId: string;
  readonly profileId: string;
  readonly tabId: string | null;
  /** Off for private browsing, and for pages another computer draws. */
  readonly available: boolean;
}) {
  const { environmentId, profileId, tabId, available } = options;
  const bridge = available ? window.desktopBridge?.browserExtensions : undefined;
  const [found, setFound] = useState<{
    readonly key: string;
    readonly extensions: ReadonlyArray<DesktopBrowserExtension>;
  }>();
  const key = JSON.stringify([environmentId, profileId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the desktop app, which owns which extensions run and their badges
  useEffect(() => {
    if (!bridge) return;
    let latest = 0;
    const read = () => {
      latest += 1;
      const request = latest;
      bridge.list({ environmentId, profileId, ...(tabId ? { tabId } : {}) }).then(
        (extensions) => {
          if (request === latest) setFound({ key, extensions: extensions ?? NONE });
        },
        () => {},
      );
    };
    read();
    const stop = bridge.onChange(read);
    return () => {
      latest = -1;
      stop();
    };
  }, [bridge, environmentId, key, profileId, tabId]);

  return bridge && found?.key === key ? found.extensions : NONE;
}

interface Props {
  readonly environmentId: string;
  readonly profileId: string;
  readonly extensions: ReadonlyArray<DesktopBrowserExtension>;
  /** Opens the Chrome Web Store as a tab of the same profile. */
  readonly onOpenStore: () => void;
}

/** Turns extensions on, off, or away, for the tab's own profile, and leads to more of them. */
export function BrowserExtensionsMenu({
  environmentId,
  profileId,
  extensions,
  onOpenStore,
}: Props) {
  const messages = useMessages();
  const gt = useGT();
  const [changing, setChanging] = useState<string>();
  if (extensions.length === 0) return null;
  const profile = { environmentId, profileId };

  const change = async ({ id, name }: DesktopBrowserExtension, status: "absent" | "off" | "on") => {
    const bridge = window.desktopBridge?.browserExtensions;
    if (!bridge) return;
    setChanging(id);
    const changed = await bridge.set({ ...profile, id, status }).catch(() => false);
    setChanging(undefined);
    if (!changed) {
      toastManager.add({
        type: "error",
        title:
          status === "on"
            ? messages(msg`Could not turn on ${{ name }}`)
            : status === "off"
              ? messages(msg`Could not turn off ${{ name }}`)
              : messages(msg`Could not remove ${{ name }}`),
      });
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title:
        status === "on"
          ? messages(msg`${{ name }} is on`)
          : status === "off"
            ? messages(msg`${{ name }} is off`)
            : messages(msg`${{ name }} removed`),
      data: { compact: true },
      actionProps: {
        children: messages(msg("Reload open pages")),
        onClick: () => {
          toastManager.close(toastId);
          void bridge.reloadPages(profile);
        },
      },
    });
  };

  return (
    <MenuSub>
      <MenuSubTrigger>
        <T>Extensions</T>
      </MenuSubTrigger>
      <MenuSubPopup>
        {extensions.map((extension) => (
          <MenuCheckboxItem
            key={extension.id}
            checked={extension.status === "on" && !extension.failed}
            closeOnClick
            disabled={changing !== undefined}
            onCheckedChange={(checked) => void change(extension, checked ? "on" : "off")}
          >
            {extension.name}
            {extension.failed ? (
              <span className="ms-2 text-muted-foreground">{gt`Did not start`}</span>
            ) : null}
          </MenuCheckboxItem>
        ))}
        {extensions.some(({ status }) => status !== "absent") ? <MenuSeparator /> : null}
        {extensions
          .filter(({ status }) => status !== "absent")
          .map((extension) => (
            <MenuItem
              key={extension.id}
              inset
              disabled={changing !== undefined}
              onClick={() => void change(extension, "absent")}
            >
              <T>
                Remove <Var>{extension.name}</Var>
              </T>
            </MenuItem>
          ))}
        <MenuSeparator />
        <MenuItem inset onClick={onOpenStore}>
          <T>Chrome Web Store</T>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

/** A button on the line that is not shown takes no key, and no reader either. */
function keepShownOnly(group: HTMLDivElement | null) {
  if (!group) return undefined;
  const mark = () => {
    for (const each of group.children)
      if (each instanceof HTMLElement) each.inert = each.offsetTop >= group.clientHeight;
  };
  mark();
  return observeResize(group, mark);
}

/**
 * The toolbar buttons of the profile's running extensions; the toolbar shows it when one has a
 * button. A narrow panel shows the ones that fit, whole: the rest wrap to a line below that is not
 * shown, and the address keeps its place.
 */
export function BrowserExtensionButtons({
  tabId,
  extensions,
}: {
  readonly tabId: string | null;
  readonly extensions: ReadonlyArray<DesktopBrowserExtension>;
}) {
  // Made anew when a button comes or goes: which ones fit is found again.
  const count = extensions.filter(({ action }) => action).length;
  return (
    <div
      key={count}
      ref={keepShownOnly}
      data-browser-extension-buttons
      className="relative flex h-7 min-w-0 flex-wrap gap-x-1 gap-y-2 overflow-clip [overflow-clip-margin:2px] sm:h-6"
    >
      {/* The first line always takes its first item, even one too wide for it: this one. */}
      <span aria-hidden className="-me-1 h-7 w-0 sm:h-6" />
      {extensions.map(({ id, name, action }) =>
        action ? (
          <SharedTooltipTrigger
            key={id}
            label={action.title ?? name}
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                className="relative"
                aria-label={action.title ?? name}
                disabled={tabId === null}
                onClick={(event) => {
                  const { x, y, width, height } = event.currentTarget.getBoundingClientRect();
                  if (tabId)
                    void window.desktopBridge?.browserExtensions?.press({
                      tabId,
                      id,
                      anchor: { x, y, width, height },
                    });
                }}
              />
            }
          >
            {action.icon ? (
              <img src={action.icon} alt="" className="size-4" draggable={false} />
            ) : (
              <PuzzleIcon />
            )}
            {action.badge ? (
              <span
                className="absolute -end-0.5 -bottom-0.5 rounded-sm bg-primary px-0.5 text-[8px] leading-3 font-medium text-primary-foreground"
                style={action.badgeColor ? { backgroundColor: action.badgeColor } : undefined}
              >
                {action.badge}
              </span>
            ) : null}
          </SharedTooltipTrigger>
        ) : null,
      )}
    </div>
  );
}
