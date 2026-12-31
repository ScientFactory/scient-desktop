import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseUrl,
} from "~/components/desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "~/components/desktopUpdate.toast";
import { SidebarUpdateReleaseNotes } from "~/components/sidebar/SidebarUpdateReleaseNotes";
import {
  clearSavedUpdateEverythingResult,
  saveUpdateEverythingResult,
  useUpdateEverythingRun,
} from "~/components/sidebar/updateEverythingRun";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import { usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { isUpdateRunActive } from "./otherUpdates.logic";
import { useLocalWorkBlocksRestart } from "./restartWhenIdle";
import { installDesktopUpdateNow } from "./updateReadyNotice";
import {
  isActiveEditingElement,
  isUpdateReadyCardEligible,
  shouldRevealUpdateReadyCardOnReturn,
  UPDATE_READY_CARD_DISMISS_DURATION_MS,
} from "./updateReadyCard.logic";

const DISMISS_STORAGE_KEY = "scient:update-ready-card:dismissed-until";
const USER_ACTIVITY_THROTTLE_MS = 30_000;

function readLocalDismissedUntil(): number | null {
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalDismissedUntil(until: number): void {
  try {
    window.localStorage.setItem(DISMISS_STORAGE_KEY, String(until));
  } catch {
    // Storage may be unavailable in restricted contexts; desktop state remains authoritative.
  }
}

interface SidebarUpdateReadyCardProps {
  /**
   * `header`: sits below the top Update pill when the icon rail is enabled (pushes thread list down).
   * `footer`: sits above the footer row when the icon rail is disabled (pushes thread list up).
   */
  readonly placement: "header" | "footer";
}

/**
 * Inline sidebar card surfacing a ready desktop update upon foreground return after >=1 hour away
 * or on the next foreground return after 24 hours ready. Never interrupts active agents, Compute,
 * or active editing, and shares its 24-hour dismissal across all windows and restarts.
 */
export function SidebarUpdateReadyCard({ placement }: SidebarUpdateReadyCardProps) {
  if (!isElectron) return null;
  return <SidebarUpdateReadyCardContent placement={placement} />;
}

function SidebarUpdateReadyCardContent({ placement }: SidebarUpdateReadyCardProps) {
  const state = useDesktopUpdateState();
  const gt = useGT();
  const messages = useMessages();
  const updatesDenial = managedUpdatesDenial(usePrimaryManagedPolicy(), messages);
  const localWorkBlocksRestart = useLocalWorkBlocksRestart();
  const run = useUpdateEverythingRun();
  const [revealedVersion, setRevealedVersion] = useState<string | null>(null);
  const [localDismissedUntil, setLocalDismissedUntil] = useState<number | null>(
    readLocalDismissedUntil,
  );
  const [isRestarting, setIsRestarting] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const firstReadyRef = useRef<{ version: string; at: number } | null>(null);
  const awaySinceRef = useRef<number | null>(null);
  const lastActivitySentRef = useRef(0);
  const pendingReturnRef = useRef<{
    readonly version: string;
    readonly awayMs: number;
    readonly returnedAt: number;
  } | null>(null);

  const downloadedVersion = state ? getDesktopUpdateDownloadedVersion(state) : null;

  const effectiveDismissedUntil = Math.max(
    localDismissedUntil ?? 0,
    state?.readyCardDismissedUntil ?? 0,
  );
  const dismissedUntil = effectiveDismissedUntil > 0 ? effectiveDismissedUntil : null;

  const evaluateForegroundReturn = useStableCallback((awayMs: number, returnedAt: number) => {
    setNowMs(returnedAt);
    if (!state || !downloadedVersion) return;
    if (firstReadyRef.current?.version !== downloadedVersion) {
      firstReadyRef.current = {
        version: downloadedVersion,
        at: state.readySince ?? returnedAt,
      };
    }
    const readySince = state.readySince ?? firstReadyRef.current.at;
    const qualifiesWithoutWorkBlock = shouldRevealUpdateReadyCardOnReturn({
      state,
      managedDenial: updatesDenial,
      dismissedUntil,
      now: returnedAt,
      awayMs,
      readySince,
      activeWorkBlocking: false,
    });
    if (!qualifiesWithoutWorkBlock) return;
    const activeWorkBlocking =
      localWorkBlocksRestart() || isActiveEditingElement(document.activeElement);
    if (activeWorkBlocking) {
      // Remember the qualifying foreground return so composer focus or briefly-finishing work
      // defers rather than permanently suppressing the ready card.
      pendingReturnRef.current = { version: downloadedVersion, awayMs, returnedAt };
      return;
    }
    pendingReturnRef.current = null;
    setRevealedVersion(downloadedVersion);
  });

  const recheckPendingReturn = useStableCallback(() => {
    const pending = pendingReturnRef.current;
    if (!pending || !state || !downloadedVersion) return;
    if (pending.version !== downloadedVersion) {
      pendingReturnRef.current = null;
      return;
    }
    const activeWorkBlocking =
      localWorkBlocksRestart() || isActiveEditingElement(document.activeElement);
    if (activeWorkBlocking) return;
    const now = Date.now();
    setNowMs(now);
    const readySince = state.readySince ?? firstReadyRef.current?.at ?? pending.returnedAt;
    if (
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: updatesDenial,
        dismissedUntil,
        now,
        awayMs: pending.awayMs,
        readySince,
        activeWorkBlocking: false,
      })
    ) {
      pendingReturnRef.current = null;
      setRevealedVersion(downloadedVersion);
    }
  });

  // Subscribe to main-process foreground-return events (authoritative across all windows & sleep)
  // and mirror fallback blur/focus/visibility transitions plus cross-window storage dismissal.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes with desktop/window focus and cross-window dismissal events
  useEffect(() => {
    const bridge = window.desktopBridge;
    const unsubscribeForeground = bridge?.onForegroundReturn?.(({ awayMs, returnedAt }) => {
      awaySinceRef.current = null;
      evaluateForegroundReturn(awayMs, returnedAt);
    });

    const onBlur = () => {
      awaySinceRef.current ??= Date.now();
    };
    const onFocus = () => {
      const since = awaySinceRef.current;
      awaySinceRef.current = null;
      if (since !== null && !bridge?.onForegroundReturn) {
        const now = Date.now();
        evaluateForegroundReturn(Math.max(0, now - since), now);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        awaySinceRef.current ??= Date.now();
      } else if (document.visibilityState === "visible") {
        const since = awaySinceRef.current;
        awaySinceRef.current = null;
        if (since !== null && !bridge?.onForegroundReturn) {
          const now = Date.now();
          evaluateForegroundReturn(Math.max(0, now - since), now);
        }
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== DISMISS_STORAGE_KEY) return;
      setNowMs(Date.now());
      setLocalDismissedUntil(readLocalDismissedUntil());
    };
    const reportActivity = () => {
      if (!bridge?.reportUserActivity) return;
      const now = Date.now();
      if (now - lastActivitySentRef.current < USER_ACTIVITY_THROTTLE_MS) return;
      lastActivitySentRef.current = now;
      void bridge.reportUserActivity().catch(() => undefined);
    };

    const onFocusOut = () => {
      // Wait one microtask so document.activeElement reflects the newly focused target after blur.
      queueMicrotask(() => {
        recheckPendingReturn();
      });
    };

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("storage", onStorage);
    window.addEventListener("pointerdown", reportActivity, { passive: true });
    window.addEventListener("keydown", reportActivity, { passive: true });
    return () => {
      unsubscribeForeground?.();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pointerdown", reportActivity);
      window.removeEventListener("keydown", reportActivity);
    };
  }, [evaluateForegroundReturn, recheckPendingReturn]);

  // Clear revealed state if the downloaded version changes, is dismissed, or stops being eligible.
  const eligible = isUpdateReadyCardEligible({
    state,
    managedDenial: updatesDenial,
    dismissedUntil,
    now: nowMs,
  });
  const activeWorkNow = localWorkBlocksRestart();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals deferred return card once blocking work settles
  useEffect(() => {
    if (!activeWorkNow) {
      recheckPendingReturn();
    }
  }, [activeWorkNow, recheckPendingReturn]);
  const visible =
    eligible &&
    downloadedVersion !== null &&
    revealedVersion === downloadedVersion &&
    !activeWorkNow;

  if (!visible || !state || downloadedVersion === null) return null;

  const bridge = window.desktopBridge;
  const releaseUrl = getDesktopUpdateReleaseUrl(downloadedVersion);
  const hasEmbeddedReleaseNotes =
    (state.channel === "beta" || state.channel === "nightly") && state.releaseNotes.length > 0;

  const handleDismiss = () => {
    const now = Date.now();
    const until = now + UPDATE_READY_CARD_DISMISS_DURATION_MS;
    pendingReturnRef.current = null;
    setNowMs(now);
    setLocalDismissedUntil(until);
    setRevealedVersion(null);
    writeLocalDismissedUntil(until);
    void bridge?.dismissUpdateReadyCard?.(downloadedVersion).catch(() => undefined);
  };

  const handleRestart = () => {
    if (!bridge || isRestarting) return;
    setIsRestarting(true);
    const shouldSaveRun = isUpdateRunActive(run);
    if (shouldSaveRun) {
      saveUpdateEverythingResult({
        localVersion: downloadedVersion,
        updatedServers: 0,
        updatedProviders: 0,
        failures: [],
        restarting: [],
      });
    }
    void installDesktopUpdateNow(bridge, undefined, downloadedVersion).then((installed) => {
      if (!installed && shouldSaveRun) clearSavedUpdateEverythingResult();
      setIsRestarting(false);
    });
  };

  return (
    <div
      className={cn(
        "@container/update-ready-card group-data-[collapsible=icon]:hidden shrink-0",
        placement === "header" ? "px-2 pt-2 pb-1" : "w-full",
      )}
    >
      <section
        aria-label={gt`A new version of Scient is ready`}
        className="relative w-full overflow-hidden rounded-xl border border-border/80 bg-card px-2.5 py-2 text-card-foreground shadow-xs"
        data-scient-update-ready-card=""
        data-placement={placement}
      >
        <div className="flex items-start justify-between gap-1.5">
          <h2 className="min-w-0 text-xs font-semibold leading-4 text-foreground text-pretty">
            <T>A new version of Scient is ready</T>
          </h2>
          <Button
            aria-label={gt`Dismiss update reminder for 24 hours`}
            focus="edge"
            onClick={handleDismiss}
            size="icon-micro"
            variant="ghost-inset"
          >
            <XIcon aria-hidden />
          </Button>
        </div>

        <div className="mt-2 flex justify-center">
          <Button
            disabled={isRestarting}
            focus="edge"
            onClick={handleRestart}
            size="compact-sm"
            variant="default"
          >
            <RefreshCwIcon aria-hidden />
            <span>
              <T>Restart to update</T>
            </span>
          </Button>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 rtl:flex-row-reverse">
          {hasEmbeddedReleaseNotes ? (
            <Popover>
              <PopoverTrigger
                render={<Button focus="edge" size="compact-sm" variant="ghost-inset" />}
              >
                <span>
                  <T>Release notes</T>
                </span>
              </PopoverTrigger>
              <PopoverPopup
                align="start"
                side={placement === "header" ? "bottom" : "top"}
                width="md"
              >
                <SidebarUpdateReleaseNotes embedded shell={bridge} state={state} tooltip="" />
              </PopoverPopup>
            </Popover>
          ) : releaseUrl ? (
            <Button
              focus="edge"
              onClick={() => {
                void openDesktopUpdateReleaseNotes(bridge, releaseUrl);
              }}
              size="compact-sm"
              variant="ghost-inset"
            >
              <span>
                <T>Release notes</T>
              </span>
              <ArrowRightIcon aria-hidden className="-rotate-45 rtl:-rotate-135" />
            </Button>
          ) : null}
          <bdi
            dir="ltr"
            className="ms-auto min-w-0 text-end text-2xs leading-4 wrap-anywhere text-muted-foreground"
          >
            v{downloadedVersion}
          </bdi>
        </div>
      </section>
    </div>
  );
}
