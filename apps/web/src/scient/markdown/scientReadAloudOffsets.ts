import type { Root, RootContent } from "hast";

const OFFSET_PROPERTIES = ["dataSpeechStart", "dataSpeechEnd", "dataMathStart", "dataMathEnd"];

/**
 * Moves read aloud's markdown ranges (`rehypeSpeechOffsets`, formula ranges) from a block's own
 * offsets to its message's. Chat renders a finished reply block by block, and read aloud matches
 * these ranges against the whole message.
 */
export function shiftReadAloudOffsets(tree: Root, offset: number) {
  const visit = (node: Root | RootContent) => {
    if (node.type === "element") {
      for (const name of OFFSET_PROPERTIES) {
        const value = node.properties[name];
        if (typeof value === "number") node.properties[name] = value + offset;
      }
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
}
