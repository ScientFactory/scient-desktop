import * as Stream from "effect/Stream";

// A string can hold this text only with its quotes escaped, so a match is always the key itself.
const KEY = Buffer.from('"keywords":[');
const NEWLINE = 0x0a;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN = 0x5b;
const CLOSE = 0x5d;

/** How many of the last bytes could begin `KEY`, whose rest is in the next chunk. */
function partialKeyLength(bytes: Buffer): number {
  for (let length = Math.min(KEY.length - 1, bytes.length); length > 0; length--)
    if (bytes.subarray(bytes.length - length).equals(KEY.subarray(0, length))) return length;
  return 0;
}

function makeKeywordFilter() {
  let held = Buffer.alloc(0);
  // Inside a `keywords` array: its bracket depth, and whether a string is open there.
  let depth = 0;
  let inString = false;
  let escaped = false;

  /**
   * The index of the array's closing bracket, or the chunk's end if it is not there yet. A line's
   * end closes it too: a broken line must not take the next message with it.
   */
  const skipArray = (bytes: Buffer, from: number) => {
    for (let index = from; index < bytes.length; index++) {
      const byte = bytes[index];
      if (byte === NEWLINE) {
        depth = 0;
        inString = false;
        escaped = false;
        return index;
      }
      if (escaped) escaped = false;
      else if (byte === QUOTE) inString = !inString;
      else if (inString) escaped = byte === BACKSLASH;
      else if (byte === OPEN) depth++;
      else if (byte === CLOSE && --depth === 0) return index;
    }
    return bytes.length;
  };

  return {
    push: (input: Uint8Array): Uint8Array => {
      const bytes = Buffer.concat([held, input]);
      held = Buffer.alloc(0);
      const kept: Buffer[] = [];
      let at = depth > 0 ? skipArray(bytes, 0) : 0;
      while (at < bytes.length) {
        const key = bytes.indexOf(KEY, at);
        if (key === -1) {
          const end = bytes.length - partialKeyLength(bytes.subarray(at));
          kept.push(bytes.subarray(at, end));
          held = bytes.subarray(end);
          break;
        }
        const values = key + KEY.length;
        kept.push(bytes.subarray(at, values));
        depth = 1;
        at = skipArray(bytes, values);
      }
      return Buffer.concat(kept);
    },
    end: (): Uint8Array => held,
  };
}

/**
 * Codex answers `plugin/list` with its whole directory in one message. Most of it is each plugin's
 * search keywords, which Scient does not use and which took the message past the client's size
 * limit (207 MB in December 2026, 148 MB of it keywords). They are dropped as they arrive.
 */
export const omitPluginKeywords = <E, R>(
  stdout: Stream.Stream<Uint8Array, E, R>,
): Stream.Stream<Uint8Array, E, R> =>
  Stream.suspend(() => {
    const filter = makeKeywordFilter();
    return stdout.pipe(
      Stream.map(filter.push),
      Stream.concat(Stream.sync(filter.end)),
      Stream.filter((bytes) => bytes.length > 0),
    );
  });
