import { useLegendListRef } from "~/hooks/useLegendListRef";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isMonospaceFamily, queryInstalledFontFamilies } from "../../appearanceFonts";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
  ComboboxPopup,
  ComboboxTrigger,
} from "../ui/combobox";
import { SelectButton } from "../ui/select";
import {
  DEFAULT_FONT_VALUE,
  getFontFamilyPreference,
  getFontPickerDisplayLabel,
  getFontPickerItems,
  getFontPickerPreviewFontFamily,
} from "./FontFamilyPicker.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";

function supportsFontEnumeration(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as { queryLocalFonts?: unknown }).queryLocalFonts === "function"
  );
}

type FontEnumerationState =
  | { readonly status: "unknown" }
  | { readonly status: "granted"; readonly families: readonly string[] }
  | { readonly status: "unavailable" };

let enumerationState: FontEnumerationState = supportsFontEnumeration()
  ? { status: "unknown" }
  : { status: "unavailable" };
const enumerationListeners = new Set<() => void>();

function subscribeToEnumeration(listener: () => void): () => void {
  probeAlreadyGrantedPermission();
  enumerationListeners.add(listener);
  return () => enumerationListeners.delete(listener);
}

function readEnumerationState(): FontEnumerationState {
  return enumerationState;
}

let enumerationLoad: Promise<void> | null = null;

/** Query installed fonts; call from a user gesture (the permission prompt needs one). */
export function discoverInstalledFonts(): void {
  if (enumerationState.status !== "unknown" || enumerationLoad !== null) return;
  enumerationLoad = queryInstalledFontFamilies().then((result) => {
    enumerationState =
      result.status === "granted"
        ? { status: "granted", families: result.families }
        : { status: "unavailable" };
    enumerationLoad = null;
    for (const listener of enumerationListeners) listener();
  });
}

let grantedProbeStarted = false;

/** Electron and previously granted browsers need no user gesture to enumerate fonts. */
function probeAlreadyGrantedPermission(): void {
  if (grantedProbeStarted || enumerationState.status !== "unknown") return;
  grantedProbeStarted = true;
  const permissions = typeof navigator !== "undefined" ? navigator.permissions : undefined;
  if (typeof permissions?.query !== "function") return;
  permissions.query({ name: "local-fonts" as PermissionName }).then(
    (status) => {
      if (status.state === "granted") discoverInstalledFonts();
    },
    () => {},
  );
}

export function useFontEnumeration(): FontEnumerationState {
  return useSyncExternalStore(subscribeToEnumeration, readEnumerationState);
}

/**
 * A searchable picker over every installed family, the way native editors
 * list system fonts. An unset preference keeps its semantic label in the
 * trigger while the menu also names the family it currently resolves to.
 */
export function FontFamilyPicker({
  ariaLabel,
  triggerWidth = "default",
  defaultFamily,
  defaultPreviewFontFamily,
  defaultOptionLabel,
  selectedFamily,
  requireMonospace = false,
  initialOpen = false,
  onSelect,
}: {
  ariaLabel: string;
  triggerWidth?: "default" | "content";
  defaultFamily: string;
  /** CSS stack that an unset preference actually uses. */
  defaultPreviewFontFamily: string;
  /** Semantic meaning of an unset preference, e.g. "System default". */
  defaultOptionLabel: string;
  selectedFamily: string;
  requireMonospace?: boolean;
  initialOpen?: boolean;
  onSelect: (family: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Base UI needs an initial closed commit; mounting open loses exit transitionend and leaves the popup
  // stuck.
  const [openAfterMount] = useState(initialOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the Base UI popup after its first closed commit so the entrance transition is recorded
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Base UI needs one closed commit first to record the popup's entrance style.
    if (openAfterMount) setOpen(true);
  }, [openAfterMount]);
  const listRef = useRef<LegendListRef | null>(null);
  const [listHeight, setListHeight] = useState(288);
  const handleMetricsChange = () => {
    const metrics = listRef.current?.getState();
    if (metrics) setListHeight(Math.min(metrics.contentLength, 288));
  };
  const scrollRef = useLegendListRef(listRef, handleMetricsChange);
  const enumeration = useFontEnumeration();

  const families = enumeration.status === "granted" ? enumeration.families : [];

  // SCIENT-FORK:START - preserve semantic default labels and their matching filter.
  const items = getFontPickerItems({ families, query, defaultFamily, defaultOptionLabel });
  // SCIENT-FORK:END

  const selectedValue = selectedFamily.length === 0 ? DEFAULT_FONT_VALUE : selectedFamily;

  const handlePick = (value: string) => {
    setOpen(false);
    if (value !== DEFAULT_FONT_VALUE && requireMonospace && !isMonospaceFamily(value)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`"${{ font: value }}" isn't monospace`,
          description: gt`Code and terminal need a fixed-width font, so the current font was kept.`,
        }),
      );
      return;
    }
    onSelect(getFontFamilyPreference(value));
  };

  const renderItem = (item: string, index: number) => {
    const isDefault = item === DEFAULT_FONT_VALUE;
    const family = isDefault ? defaultFamily : item;
    const previewFontFamily = getFontPickerPreviewFontFamily(item, defaultPreviewFontFamily);
    return (
      <ComboboxItem hideIndicator index={index} key={item} value={item}>
        <div className="flex w-full min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate" style={{ fontFamily: previewFontFamily }}>
            {isDefault ? defaultOptionLabel : family}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {isDefault ? (
              <span className="max-w-28 truncate text-3xs text-muted-foreground/60">
                {gt`Currently ${{ family: defaultFamily }}`}
              </span>
            ) : null}
            {item === selectedValue ? (
              <CheckIcon className="size-3.5 text-muted-foreground" />
            ) : null}
          </span>
        </div>
      </ComboboxItem>
    );
  };

  const extraData = { items, selectedValue, defaultFamily };

  return (
    <Combobox
      items={items}
      filteredItems={items}
      autoHighlight
      virtualized
      open={open}
      onOpenChange={setOpen}
      // Clearing on open would leave the selection highlight matched against the stale filtered list;
      // clearing on close-start would show the full list for a frame before the popup is gone.
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) setQuery("");
      }}
      value={selectedValue}
      onValueChange={(next) => {
        if (typeof next === "string") handlePick(next);
      }}
      onItemHighlighted={(_value, eventDetails) => {
        if (!open || eventDetails.index < 0 || eventDetails.reason !== "keyboard") return;
        void listRef.current?.scrollIndexIntoView?.({ index: eventDetails.index, animated: false });
      }}
    >
      <ComboboxTrigger
        aria-label={ariaLabel}
        render={<SelectButton size="sm" width={triggerWidth} />}
      >
        {getFontPickerDisplayLabel(selectedFamily, defaultOptionLabel)}
      </ComboboxTrigger>
      <ComboboxPopup align="end" className="flex w-72 flex-col">
        <ComboboxSearchInput
          placeholder={gt`Search fonts…`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ComboboxEmpty>
            <T>No fonts found.</T>
          </ComboboxEmpty>
          {/* Short windows cap the popup; every level down to the list must shrink or rows are clipped unreachably. */}
          <div className="relative flex min-h-0 max-h-72 w-full flex-1 flex-col overflow-hidden">
            <ComboboxListVirtualized className="flex min-h-0 flex-col">
              <LegendList<string>
                ref={scrollRef}
                data={items}
                dataKey={query}
                initialScrollOffset={0}
                // Base UI selects virtualized rows by index; rerender surviving items when filtering changes
                // their indices.
                extraData={extraData}
                keyExtractor={(item) => item}
                renderItem={({ item, index }) => renderItem(item, index)}
                estimatedItemSize={30}
                drawDistance={360}
                onScroll={handleMetricsChange}
                onLayout={handleMetricsChange}
                onReady={handleMetricsChange}
                className="min-h-0"
                style={{ height: listHeight }}
              />
            </ComboboxListVirtualized>
          </div>
        </div>
      </ComboboxPopup>
    </Combobox>
  );
}
