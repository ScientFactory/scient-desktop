import {
  MarkdownLedgerRefusedError,
  sharedMarkdownLedgerParser,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import { SYNC_FULL_PARSE_LENGTH } from "../prosemirror/session";

/** Plain text the refusing parser below refuses wherever it appears; typed like any word. */
export const REFUSED_MARKER = "REFUSED";

/**
 * Rendered's whole-text parser, refusing every text that holds `marker` and parsing every
 * other one with `inner` (the app's own parser unless given). `refused` counts refusals.
 */
export function refusingLedgerParser(
  marker = REFUSED_MARKER,
  inner: MarkdownLedgerParser = sharedMarkdownLedgerParser(),
) {
  let refused = 0;
  const parser: MarkdownLedgerParser = {
    get usesWorker() {
      return inner.usesWorker;
    },
    parse: (source, signal) => {
      if (!source.includes(marker)) return inner.parse(source, signal);
      refused += 1;
      return Promise.reject(new MarkdownLedgerRefusedError(`The test refuses "${marker}".`));
    },
    // The inner parser is shared with the rest of the page; it stays open.
    dispose: () => {},
  };
  return {
    parser,
    get refused() {
      return refused;
    },
  };
}

/**
 * One paragraph over the length Rendered parses on the main thread, without a final line
 * break: an edit in it is past what a window parse takes, so it goes to the whole-text parser.
 */
export function longParagraph(word = "Long"): string {
  const lines = Array.from(
    { length: 260 },
    (_, i) => `${word} line ${i} keeps one paragraph going past the window it may parse.`,
  );
  const paragraph = lines.join("\n");
  if (paragraph.length <= SYNC_FULL_PARSE_LENGTH) throw new Error("The paragraph is too short.");
  return paragraph;
}
