import { DocxEditor, useChromeTranslate, useEditorState } from "@docx-editor.dev/react";
import { useGT } from "gt-react";
import {
  AlignLeft,
  AlignRight,
  AlignCenter,
  AlignJustify,
  MessageSquareText,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { WordOverflow } from "./WordOverflow";
import { WordTableMenu } from "./WordTableMenu";
import { WordTooltips } from "./WordTooltips";

import { WordZoom } from "./WordZoom";

const { Menu, Toolbar } = DocxEditor;
const alignmentIcons = {
  left: AlignLeft,
  right: AlignRight,
  center: AlignCenter,
  both: AlignJustify,
};

/** Keep these commands available even when the formatting strip collapses.
 * Use the editor's live commands without enabling its file picker or downloads. */
export function WordMenus({ onSave }: { readonly onSave: () => void }) {
  // The packaged editor exposes a title slot but no toolbar slot. Its pinned
  // group stays mounted and measures the new menus for the overflow layout.
  const [title, setTitle] = useState<HTMLDivElement | null>(null);
  const root = title?.closest(".scient-word");
  const group = root?.querySelector(
    '[data-toolbar-fixed]:has([data-toolbar-item="review.editingMode"])',
  );
  const bar = group?.closest<HTMLElement>(".docx-toolbar");
  return (
    <>
      <div ref={setTitle} className="scient-word-session">
        <WordZoom />
        <Toolbar.Comments icon={<MessageSquareText size={15} />} />
        <Toolbar.EditingMode />
      </div>
      {root && <WordTooltips root={root} />}
      {bar && group && <WordOverflow bar={bar} group={group} />}
      {group && createPortal(<FormattingMenus onSave={onSave} />, group)}
    </>
  );
}

function FormattingMenus({ onSave }: { readonly onSave: () => void }) {
  const gt = useGT();
  const translate = useChromeTranslate();
  const alignment = useEditorState(({ formatting }) => formatting?.alignment);
  const Alignment = alignmentIcons[alignment ?? "left"];
  return (
    <Menu
      onSave={onSave}
      preset={false}
      overflow={false}
      t={(key) =>
        key === "dialogs.paragraph.menuRow" ? gt`Line spacing options…` : translate(key)
      }
    >
      <Menu.Insert icon={<Plus size={15} />}>
        <WordTableMenu />
      </Menu.Insert>
      <Menu.Format icon={<Alignment size={17} />} label={gt`Align`} preset={false}>
        <Menu.Item slotId="alignment.left" />
        <Menu.Item slotId="alignment.center" />
        <Menu.Item slotId="alignment.right" />
        <Menu.Item slotId="alignment.justify" />
        <Menu.Separator />
        <Menu.Item slotId="direction.ltr" />
        <Menu.Item slotId="direction.rtl" />
        <Menu.Separator />
        {/* This slot launches a dialog through the menu host, not a formatting command. */}
        <Menu.Entry entry={{ kind: "item", slot: "paragraph.dialog" }} />
      </Menu.Format>
    </Menu>
  );
}
