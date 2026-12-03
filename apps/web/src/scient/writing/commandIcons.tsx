import {
  Bold,
  Code,
  createLucideIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListX,
  Plus,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  TextInitial,
  TextQuote,
  Undo2,
} from "lucide-react";

import type { WritingCommandId } from "./commandNames";

/** Lucide's underline with the U drawn one unit lower, so it sits closer to its bar and matches Bold and Italic. */
const UnderlineIcon = createLucideIcon("scient-underline", [
  ["path", { d: "M6 4v7a6 6 0 0 0 12 0V4", key: "letter" }],
  ["line", { x1: "4", x2: "20", y1: "20", y2: "20", key: "bar" }],
]);

/** The one icon for each shared writing command; see `commandNames.ts`. */
export function WritingCommandIcon(props: {
  readonly command: WritingCommandId;
  readonly className?: string;
}) {
  const className = props.className ?? "size-4";
  switch (props.command) {
    case "undo":
      return <Undo2 className={className} />;
    case "redo":
      return <Redo2 className={className} />;
    case "bold":
      return <Bold className={className} strokeWidth={2.5} />;
    case "italic":
      return <Italic className={className} />;
    case "underline":
      return <UnderlineIcon className={className} />;
    case "strikethrough":
      return <Strikethrough className={className} />;
    case "inlineCode":
      return <Code className={className} />;
    case "clearFormatting":
      return <RemoveFormatting className={className} />;
    case "link":
      return <Link2 className={className} />;
    case "text":
      return <TextInitial className={className} />;
    case "quote":
      return <TextQuote className={className} />;
    case "bulletList":
      return <List className={className} />;
    case "numberedList":
      return <ListOrdered className={className} />;
    case "noList":
      return <ListX className={className} />;
    case "insert":
      return <Plus className={className} />;
  }
}
