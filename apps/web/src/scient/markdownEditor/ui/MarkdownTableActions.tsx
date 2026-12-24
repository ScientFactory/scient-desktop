import { T, useGT } from "gt-react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  BetweenHorizontalEnd,
  BetweenVerticalEnd,
  Columns3,
  Eraser,
  Merge,
  PanelTop,
  Rows3,
  Split,
  Table as TableIcon,
  Trash2,
} from "lucide-react";
import { MenuSeparator } from "~/components/ui/menu";
import { DockCommandItem as MenuItem, DockDivider } from "../../writing/dockChrome";
import type { ScientMarkdownCommand } from "../prosemirror/commands";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { CommandButton } from "./MarkdownCommandButton";

export function TableMenuItems({ controller }: { readonly controller: ScientMarkdownEditorView }) {
  const gt = useGT();
  const execute = (command: ScientMarkdownCommand) => {
    controller.execute(command);
  };

  return (
    <>
      <MenuItem onClick={() => execute("select-table")}>
        <TableIcon />
        <span>
          <T>Select whole table</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("add-row-before")}>
        <ArrowUpToLine />
        <span>
          <T>Add row above</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("add-row-after")}>
        <ArrowDownToLine />
        <span>
          <T>Add row below</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("add-column-before")}>
        <ArrowLeftToLine />
        <span>
          <T>Add column before</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("add-column-after")}>
        <ArrowRightToLine />
        <span>
          <T>Add column after</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled title={gt`Markdown tables use one header row.`}>
        <PanelTop />
        <span>
          <T>Toggle header cell</T>
        </span>
      </MenuItem>
      <MenuItem disabled title={gt`Merged cells cannot be saved in a Markdown table.`}>
        <Merge />
        <span>
          <T>Merge selected cells</T>
        </span>
      </MenuItem>
      <MenuItem disabled title={gt`Merged cells cannot be saved in a Markdown table.`}>
        <Split />
        <span>
          <T>Split cell</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("align-column-left")}>
        <AlignLeft />
        <span>
          <T>Align column left</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-center")}>
        <AlignCenter />
        <span>
          <T>Align column center</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-right")}>
        <AlignRight />
        <span>
          <T>Align column right</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-default")}>
        <Eraser />
        <span>
          <T>Clear column alignment</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem variant="destructive" onClick={() => execute("delete-row")}>
        <Rows3 />
        <span>
          <T>Delete row</T>
        </span>
      </MenuItem>
      <MenuItem variant="destructive" onClick={() => execute("delete-column")}>
        <Columns3 />
        <span>
          <T>Delete column</T>
        </span>
      </MenuItem>
      <MenuItem variant="destructive" onClick={() => execute("delete-table")}>
        <Trash2 />
        <span>
          <T>Delete table</T>
        </span>
      </MenuItem>
    </>
  );
}

export function TableActions({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  return (
    <span
      className="flex shrink-0 items-center gap-0.5"
      role="group"
      aria-label={gt`Table actions`}
    >
      <CommandButton
        controller={controller}
        command="add-row-after"
        label={gt`Add row below`}
        icon={<BetweenHorizontalEnd className="size-4" />}
      />
      <CommandButton
        controller={controller}
        command="add-column-after"
        label={gt`Add column after`}
        icon={<BetweenVerticalEnd className="size-4" />}
      />
      <DockDivider />
      <CommandButton
        controller={controller}
        command="align-column-left"
        label={gt`Align column left`}
        icon={<AlignLeft className="size-4" />}
        active={snapshot.tableAlignment === "left"}
      />
      <CommandButton
        controller={controller}
        command="align-column-center"
        label={gt`Align column center`}
        icon={<AlignCenter className="size-4" />}
        active={snapshot.tableAlignment === "center"}
      />
      <CommandButton
        controller={controller}
        command="align-column-right"
        label={gt`Align column right`}
        icon={<AlignRight className="size-4" />}
        active={snapshot.tableAlignment === "right"}
      />
    </span>
  );
}
