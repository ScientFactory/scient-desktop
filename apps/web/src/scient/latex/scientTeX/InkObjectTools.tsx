import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Grid3X3,
  Hash,
  ListOrdered,
  MoveHorizontal,
  Omega,
  Square,
  TableCellsMerge,
  TableProperties,
  Trash2,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { MenuRadioGroup, MenuSeparator } from "~/components/ui/menu";
import {
  DockButton,
  DockCommandItem,
  DockCommandRadioItem,
  DockMenu,
} from "../../writing/dockChrome";
import { LatexContextTools } from "../LatexContextTools";
import { LatexFooterSubmenu } from "../LatexFooterSubmenu";
import type { InkToolActions } from "./useInkFormatting";

export function InkObjectTools({
  inkState,
  readOnly,
  hasAction,
  runAction,
  runInkCommand,
  setActiveObjectPosition,
  onMathPicker,
}: InkToolActions & {
  setActiveObjectPosition: (value: string | null) => void;
  onMathPicker: (picker: "matrix" | "symbols") => void;
}) {
  const gt = useGT();
  // The focused field can be math inside a table, heading or caption.
  // Keep the enclosing controls available on that same row.
  const mathButtons = inkState.math ? (
    <>
      <DockButton
        label={gt`Symbols & structures`}
        icon={<Omega aria-hidden="true" />}
        onClick={() => onMathPicker("symbols")}
      />
      <DockButton
        label={gt`Insert matrix`}
        icon={<Grid3X3 aria-hidden="true" />}
        onClick={() => onMathPicker("matrix")}
      />
    </>
  ) : null;

  const tableContextToolbar = inkState.table ? (
    <div
      className="scient-latex-context-toolbar scient-latex-table-context"
      data-context-presentation="inline"
      role="toolbar"
      aria-label={gt`Table tools`}
      data-context-name={gt({ context: "LaTeX object" })`Table`}
      data-context-position={gt`Table · row ${{ row: inkState.table.row + 1 }}, column ${{ column: inkState.table.column + 1 }}`}
      onClick={(event) => event.stopPropagation()}
    >
      {mathButtons}
      <DockMenu
        label={gt`Rows & columns`}
        icon={<TableProperties aria-hidden="true" />}
        commandScope="latex"
        chevron={false}
        side="top"
      >
        <LatexFooterSubmenu label={<T>Rows</T>}>
          <DockCommandItem
            disabled={readOnly || !hasAction("insertRowAbove")}
            onClick={() => runAction("insertRowAbove")}
          >
            {gt`Insert above`}
          </DockCommandItem>
          <DockCommandItem
            disabled={readOnly || !hasAction("addRow")}
            onClick={() => runAction("addRow")}
          >
            {gt`Insert below`}
          </DockCommandItem>
          <MenuSeparator />
          <DockCommandItem
            disabled={readOnly || !hasAction("deleteRow")}
            variant="destructive"
            onClick={() => runAction("deleteRow")}
          >
            {gt`Delete row`}
          </DockCommandItem>
        </LatexFooterSubmenu>
        <LatexFooterSubmenu label={<T>Columns</T>}>
          <DockCommandItem
            disabled={readOnly || !hasAction("insertColumnLeft")}
            onClick={() => runAction("insertColumnLeft")}
          >
            {gt`Insert left`}
          </DockCommandItem>
          <DockCommandItem
            disabled={readOnly || !hasAction("addColumn")}
            onClick={() => runAction("addColumn")}
          >
            {gt`Insert right`}
          </DockCommandItem>
          <MenuSeparator />
          <DockCommandItem
            disabled={readOnly || !hasAction("deleteColumn")}
            variant="destructive"
            onClick={() => runAction("deleteColumn")}
          >
            {gt`Delete column`}
          </DockCommandItem>
        </LatexFooterSubmenu>
        <MenuSeparator />
        <DockCommandItem
          disabled={readOnly || !hasAction("deleteTable")}
          variant="destructive"
          onClick={() => runAction("deleteTable")}
        >
          {gt`Delete table`}
        </DockCommandItem>
      </DockMenu>
      <DockMenu
        label={gt({ context: "table cells menu" })`Cells`}
        icon={<TableCellsMerge aria-hidden="true" />}
        commandScope="latex"
        chevron={false}
        side="top"
      >
        <DockCommandItem
          disabled={readOnly || !hasAction("mergeRight")}
          onClick={() => runAction("mergeRight")}
        >
          {gt`Merge cells`}
        </DockCommandItem>
        <DockCommandItem
          disabled={readOnly || !hasAction("unmerge")}
          onClick={() => runAction("unmerge")}
        >
          {gt`Split cell`}
        </DockCommandItem>
      </DockMenu>
      <DockMenu
        label={gt`Appearance`}
        icon={
          inkState.table.alignment === "right" ? (
            <AlignRight aria-hidden="true" />
          ) : inkState.table.alignment === "center" ? (
            <AlignCenter aria-hidden="true" />
          ) : (
            <AlignLeft aria-hidden="true" />
          )
        }
        commandScope="latex"
        chevron={false}
        side="top"
      >
        <MenuRadioGroup value={inkState.table.alignment}>
          <DockCommandRadioItem
            value="left"
            disabled={readOnly || !hasAction("alignLeft")}
            onClick={() => runAction("alignLeft")}
          >
            {gt`Align left`}
          </DockCommandRadioItem>
          <DockCommandRadioItem
            value="center"
            disabled={readOnly || !hasAction("alignCenter")}
            onClick={() => runAction("alignCenter")}
          >
            {gt`Center column`}
          </DockCommandRadioItem>
          <DockCommandRadioItem
            value="right"
            disabled={readOnly || !hasAction("alignRight")}
            onClick={() => runAction("alignRight")}
          >
            {gt`Align right`}
          </DockCommandRadioItem>
        </MenuRadioGroup>
      </DockMenu>
    </div>
  ) : null;

  const figureContextToolbar = inkState.figure ? (
    <div
      className="scient-latex-context-toolbar scient-latex-figure-context"
      data-context-presentation="inline"
      role="toolbar"
      aria-label={gt`Figure tools`}
      data-context-name={gt`Figure`}
      data-context-position={
        inkState.figureWidth !== null
          ? gt`Figure · ${{ width: inkState.figureWidth }}%`
          : gt`Figure`
      }
      onClick={(event) => event.stopPropagation()}
    >
      {mathButtons}
      {inkState.figureWidth !== null ? (
        <DockMenu
          label={gt`Width`}
          icon={<MoveHorizontal aria-hidden="true" />}
          commandScope="latex"
          chevron={false}
          side="top"
        >
          <MenuRadioGroup value={String(inkState.figureWidth)}>
            {[40, 60, 80, 100].map((pct) => (
              <DockCommandRadioItem
                key={pct}
                value={String(pct)}
                disabled={readOnly}
                onClick={() => runInkCommand({ kind: "setFigureWidth", widthPercent: pct })}
              >
                {`${pct}%`}
              </DockCommandRadioItem>
            ))}
          </MenuRadioGroup>
        </DockMenu>
      ) : null}
      <DockButton
        label={gt`Delete figure`}
        icon={<Trash2 aria-hidden="true" />}
        disabled={readOnly}
        onClick={() => runInkCommand({ kind: "deleteBlock" })}
      />
    </div>
  ) : null;

  const listingContextToolbar = inkState.listingInfo ? (
    <div
      className="scient-latex-context-toolbar scient-latex-listing-context"
      data-context-presentation="inline"
      role="toolbar"
      aria-label={gt`Code block tools`}
      data-context-name={gt`Code block`}
      data-context-position={gt`Code`}
      onClick={(event) => event.stopPropagation()}
    >
      {mathButtons}
      <DockButton
        label={inkState.listingInfo.framed ? gt`Remove frame` : gt`Add frame`}
        icon={<Square aria-hidden="true" />}
        active={inkState.listingInfo.framed}
        disabled={readOnly}
        onClick={() =>
          runInkCommand({ kind: "setListingStyle", framed: !inkState.listingInfo!.framed })
        }
      />
      <DockButton
        label={inkState.listingInfo.numbered ? gt`Hide line numbers` : gt`Show line numbers`}
        icon={<ListOrdered aria-hidden="true" />}
        active={inkState.listingInfo.numbered}
        disabled={readOnly}
        onClick={() =>
          runInkCommand({ kind: "setListingStyle", numbered: !inkState.listingInfo!.numbered })
        }
      />
      <DockButton
        label={gt`Delete code block`}
        icon={<Trash2 aria-hidden="true" />}
        disabled={readOnly}
        onClick={() => runInkCommand({ kind: "deleteBlock" })}
      />
    </div>
  ) : null;

  const headingContextToolbar = inkState.heading ? (
    <div
      className="scient-latex-context-toolbar scient-latex-heading-context"
      data-context-presentation="inline"
      role="toolbar"
      aria-label={gt`Heading tools`}
      data-context-name={gt`Heading`}
      data-context-position={gt`Heading ${{ level: inkState.heading.level }}`}
      onClick={(event) => event.stopPropagation()}
    >
      {mathButtons}
      <DockButton
        label={inkState.heading.numbered ? gt`Remove heading number` : gt`Number heading`}
        icon={<Hash aria-hidden="true" />}
        active={inkState.heading.numbered}
        disabled={readOnly || !hasAction("toggleHeadingNumbered")}
        onClick={() => runAction("toggleHeadingNumbered")}
      />
    </div>
  ) : null;

  return (
    <LatexContextTools onPositionChange={setActiveObjectPosition} disabled={readOnly}>
      {!readOnly &&
        !inkState.multiBlock &&
        (tableContextToolbar ??
          figureContextToolbar ??
          listingContextToolbar ??
          headingContextToolbar ??
          (mathButtons && (
            <div
              className="scient-latex-context-toolbar"
              data-context-presentation="inline"
              role="toolbar"
              aria-label={gt`Math tools`}
              data-context-name={gt`Math`}
              onClick={(event) => event.stopPropagation()}
            >
              {mathButtons}
            </div>
          )))}
    </LatexContextTools>
  );
}
