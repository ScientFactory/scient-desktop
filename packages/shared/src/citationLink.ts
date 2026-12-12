import * as Option from "effect/Option";

/** The longest link read back: a long comment never makes a quote unreadable. */
const MAX_HREF_LENGTH = 240_000;

/**
 * One quote kind's link in prompt text: `[<label> quote](<protocol>://v1/?data=…)`.
 * Each kind owns its protocol, label and schema; the link format is shared.
 */
export function citationLinkCodec<A>(
  protocol: string,
  label: string,
  decode: (input: unknown) => Option.Option<A>,
) {
  const prefix = `${protocol}://v1/`;
  const format = (citation: A): string =>
    `${prefix}?${new URLSearchParams({ data: JSON.stringify(citation) })}`;
  const parse = (href: string): A | null => {
    if (!href.startsWith(prefix) || href.length > MAX_HREF_LENGTH) return null;
    try {
      const url = new URL(href);
      if (
        url.origin !== "null" ||
        url.protocol !== `${protocol}:` ||
        url.hostname !== "v1" ||
        url.pathname !== "/" ||
        url.hash ||
        url.port ||
        url.username ||
        url.password ||
        url.searchParams.size !== 1 ||
        !url.searchParams.has("data")
      )
        return null;
      return Option.getOrNull(decode(JSON.parse(url.searchParams.get("data")!)));
    } catch {
      return null;
    }
  };
  return {
    // Generated URLs encode parentheses. Reject raw opening parentheses too so a
    // run of unfinished link prefixes cannot repeatedly scan the entire prompt.
    link: new RegExp(
      String.raw`\[${label} quote\]\((${protocol}:\/\/v1\/[^\s()]{1,240000})\)`,
      "g",
    ),
    format,
    serialize: (citation: A): string => `[${label} quote](${format(citation)})`,
    parse,
  };
}
