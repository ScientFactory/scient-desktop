import { setScientClipboard } from "@t3tools/shared/markdownClipboard";

import { materializeClipboardContent } from "./clipboardContent";
import {
  clipboardSourceDirection,
  hasStrongRtl,
  markClipboardDirection,
} from "./clipboardDirection";
import { mathAwareRange, replaceRenderedMathWithSource } from "./mathClipboard";

/**
 * Gives the shared chat clipboard Scient's additions: right-to-left copies carry explicit
 * direction in `text/html`, chips and cards keep their content, and equations copy as their TeX.
 * wordsHast registers it, so every surface that renders chat Markdown copies the same way.
 */
export function registerScientClipboard(): void {
  setScientClipboard({
    hasStrongRtl,
    clipboardSourceDirection,
    markClipboardDirection,
    materializeClipboardContent,
    mathAwareRange,
    replaceRenderedMathWithSource,
  });
}
