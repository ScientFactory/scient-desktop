import { useChromeTranslate, useZoom } from "@docx-editor.dev/react";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";

/** Use the editor's zoom ladder and fitting engine. Its stock Fit width action
 * has no bounds, so the review rail always takes a full column, even at 10%.
 * An explicit ceiling lets the engine float cards when the page needs the space.
 * Match Automatic's readability floor while still allowing manual zoom below it. */
const fitWidth = { type: "fit", fit: "pageWidth", minZoom: 0.5, maxZoom: 2 } as const;

export function WordZoom() {
  const t = useChromeTranslate();
  const { zoom, mode, setMode, setZoom, zoomIn, zoomOut, canZoomIn, canZoomOut, levels } =
    useZoom();
  const percent = Math.round(zoom * 100) + "%";
  const selected = mode.type === "fixed" ? zoom : mode.maxZoom === 1 ? "auto" : "width";
  return (
    <span className="docx-toolbar__stepper" role="group" aria-label={t("zoom.zoomLevel")}>
      <button
        type="button"
        className="docx-toolbar__stepper-button"
        aria-label={t("zoom.zoomOut")}
        disabled={!canZoomOut}
        onClick={zoomOut}
      >
        −
      </button>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              className="docx-toolbar__stepper-value docx-toolbar__stepper-value--menu"
            />
          }
          aria-label={t("zoom.zoomLevel") + ": " + percent}
        >
          {percent}
          <span className="docx-toolbar__picker-caret" aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup className="max-h-[min(55vh,360px)] min-w-36 overflow-y-auto">
          <MenuRadioGroup
            value={selected}
            onValueChange={(value) => {
              if (typeof value === "number") setZoom(value);
              else setMode(value === "auto" ? "auto" : fitWidth);
            }}
          >
            <MenuRadioItem closeOnClick value="auto">
              {t("zoom.automatic")}
            </MenuRadioItem>
            <MenuRadioItem closeOnClick value="width">
              {t("zoom.fitWidth")}
            </MenuRadioItem>
            <MenuSeparator />
            {levels.map((level) => (
              <MenuRadioItem closeOnClick key={level} value={level}>
                {Math.round(level * 100)}%
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      <button
        type="button"
        className="docx-toolbar__stepper-button"
        aria-label={t("zoom.zoomIn")}
        disabled={!canZoomIn}
        onClick={zoomIn}
      >
        +
      </button>
    </span>
  );
}
