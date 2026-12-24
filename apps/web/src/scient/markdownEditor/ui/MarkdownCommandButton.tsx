import type { ReactNode } from "react";
import {
  ArrowRightLeft,
  Brackets,
  ChartColumn,
  CornerDownLeft,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image as ImageIcon,
  ListTodo,
  Minus,
  NotebookText,
  Sigma,
  SquareCode,
  Table as TableIcon,
} from "lucide-react";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { WritingDirectionIcon } from "../../writing/WritingDirectionIcon";
import { DockButton } from "../../writing/dockChrome";
import type { ScientMarkdownCommand } from "../prosemirror/commands";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut, type ScientMarkdownShortcutId } from "../shortcuts";

export const MENU_ICON_CLASS = "size-4 text-muted-foreground";

/** One icon per command, shared by the dock menus and the slash menu. */
export function commandIcon(command: ScientMarkdownCommand): ReactNode {
  const className = MENU_ICON_CLASS;
  switch (command) {
    case "bold":
      return <WritingCommandIcon command="bold" className={className} />;
    case "italic":
      return <WritingCommandIcon command="italic" className={className} />;
    case "inline-code":
      return <WritingCommandIcon command="inlineCode" className={className} />;
    case "strike":
      return <WritingCommandIcon command="strikethrough" className={className} />;
    case "paragraph":
      return <WritingCommandIcon command="text" className={className} />;
    case "heading-1":
      return <Heading1 className={className} />;
    case "heading-2":
      return <Heading2 className={className} />;
    case "heading-3":
      return <Heading3 className={className} />;
    case "heading-4":
      return <Heading4 className={className} />;
    case "heading-5":
      return <Heading5 className={className} />;
    case "heading-6":
      return <Heading6 className={className} />;
    case "bullet-list":
      return <WritingCommandIcon command="bulletList" className={className} />;
    case "ordered-list":
      return <WritingCommandIcon command="numberedList" className={className} />;
    case "task-list":
      return <ListTodo className={className} />;
    case "list-none":
      return <WritingCommandIcon command="noList" className={className} />;
    case "blockquote":
      return <WritingCommandIcon command="quote" className={className} />;
    case "code-block":
      return <SquareCode className={className} />;
    case "display-math":
      return <Sigma className={className} />;
    case "footnote":
      return <NotebookText className={className} />;
    case "table":
      return (
        <span className="text-muted-foreground">
          <TableIcon className="size-4" />
        </span>
      );
    case "image":
      return <ImageIcon className={className} />;
    case "result":
      return <ChartColumn className={className} />;
    case "wiki-link":
      return <Brackets className={className} />;
    case "horizontal-rule":
      return <Minus className={className} />;
    case "hard-break":
      return <CornerDownLeft className={className} />;
    case "direction-auto":
      return <ArrowRightLeft className={className} />;
    case "direction-ltr":
      return <WritingDirectionIcon direction="ltr" />;
    case "direction-rtl":
      return <WritingDirectionIcon direction="rtl" />;
    default:
      return <FileText className={className} />;
  }
}

export function CommandButton(props: {
  readonly active?: boolean;
  readonly command: ScientMarkdownCommand;
  readonly controller: ScientMarkdownEditorView;
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly preserveIconWeight?: boolean;
  readonly shortcut?: ScientMarkdownShortcutId;
}) {
  return (
    <DockButton
      label={props.label}
      icon={props.icon}
      active={props.active}
      disabled={props.disabled}
      preserveIconWeight={props.preserveIconWeight}
      shortcut={props.shortcut ? scientMarkdownShortcut(props.shortcut) : undefined}
      onClick={() => props.controller.execute(props.command)}
    />
  );
}
