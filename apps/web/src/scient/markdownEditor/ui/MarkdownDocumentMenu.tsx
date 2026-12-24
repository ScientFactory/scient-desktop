import { useState } from "react";
import { T, useGT } from "gt-react";
import { ArrowDown, ArrowUp, Copy, ListTree, Search, Trash2 } from "lucide-react";
import {
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { MarkdownDocumentSettings } from "./MarkdownDocumentSettings";
import { DockCommandItem as MenuItem } from "../../writing/dockChrome";
import type { ScientMarkdownBlockAction } from "../prosemirror/blocks";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut } from "../shortcuts";
import { useEditorSnapshot } from "./useEditorSnapshot";

/** The surface's permanent overflow-menu items: outline, find, block actions. */
export function BlockActionsMenuItems({
  controller,
}: {
  readonly controller: ScientMarkdownEditorView;
}) {
  const snapshot = useEditorSnapshot(controller);
  const gt = useGT();
  const findShortcut = scientMarkdownShortcut("find");
  const moveUpShortcut = scientMarkdownShortcut("moveBlockUp");
  const moveDownShortcut = scientMarkdownShortcut("moveBlockDown");
  const duplicateShortcut = scientMarkdownShortcut("duplicateBlock");
  const blockAction = (action: ScientMarkdownBlockAction) => () => {
    controller.executeBlock(action);
  };

  return (
    <>
      {snapshot.outlineItems.length === 0 ? (
        <MenuItem disabled>
          <ListTree />
          <span>
            <T>Document outline</T>
          </span>
        </MenuItem>
      ) : (
        <MenuSub>
          <MenuSubTrigger>
            <ListTree />
            <span>
              <T>Document outline</T>
            </span>
          </MenuSubTrigger>
          <MenuSubPopup className="w-60" data-keybinding-capture="">
            {snapshot.outlineItems.map((item, index) => (
              <MenuItem
                key={`${item.position}-${item.level}-${item.text}`}
                inset={item.level === 1}
                variant={index === snapshot.outlineActiveIndex ? "selected" : "default"}
                onClick={() => controller.navigateToOutline(item.position)}
              >
                <span
                  className={cn(
                    "truncate",
                    item.level === 2 && "ps-5",
                    item.level >= 3 && "ps-7 text-[13px]",
                    index === snapshot.outlineActiveIndex && "font-medium",
                  )}
                >
                  {item.text || gt`Untitled heading`}
                </span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      )}
      <MenuItem
        aria-keyshortcuts={findShortcut.ariaKeyShortcuts}
        onClick={() => controller.setFindOpen(!snapshot.findOpen)}
      >
        <Search />
        <span>
          <T>Find & Replace</T>
        </span>
        <MenuShortcut aria-hidden="true" dir="ltr">
          {findShortcut.display}
        </MenuShortcut>
      </MenuItem>
      {snapshot.editable ? (
        <>
          <MenuSeparator />
          <MenuItem
            aria-keyshortcuts={
              snapshot.canMoveBlockUp ? moveUpShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canMoveBlockUp}
            onClick={blockAction("move-up")}
          >
            <ArrowUp />
            <span>
              <T>Move block up</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {moveUpShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            aria-keyshortcuts={
              snapshot.canMoveBlockDown ? moveDownShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canMoveBlockDown}
            onClick={blockAction("move-down")}
          >
            <ArrowDown />
            <span>
              <T>Move block down</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {moveDownShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            aria-keyshortcuts={
              snapshot.canDuplicateBlock ? duplicateShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canDuplicateBlock}
            onClick={blockAction("duplicate")}
          >
            <Copy />
            <span>
              <T>Duplicate block</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {duplicateShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            disabled={!snapshot.canDeleteBlock}
            variant="destructive"
            onClick={blockAction("delete")}
          >
            <Trash2 />
            <span>
              <T>Delete block</T>
            </span>
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

export function DocumentSettingsMenu({
  controller,
}: {
  readonly controller: ScientMarkdownEditorView;
}) {
  const snapshot = useEditorSnapshot(controller);
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <MenuSub open={open} onOpenChange={setOpen}>
      <MenuSubTrigger disabled={!snapshot.editable}>
        <T>Document settings</T>
      </MenuSubTrigger>
      <MenuSubPopup
        className="w-96 max-w-[calc(100vw-2rem)]"
        aria-label={gt`Document settings`}
        finalFocus={false}
      >
        {open ? (
          <MarkdownDocumentSettings
            font={snapshot.documentFont}
            disabled={!snapshot.editable || !snapshot.documentFontEditable}
            onApply={(font) => controller.setDocumentFont(font)}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </MenuSubPopup>
    </MenuSub>
  );
}
