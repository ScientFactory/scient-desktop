import { listensOnLoopback } from "./hostClassification.ts";

/**
 * The link a URL-mode MCP elicitation asks the person to open, when it is safe to show and open:
 * https, or http on a host that reaches the environment's localhost (the test the link opener
 * routes by, so such a link never opens on the viewer's own machine). A link with credentials,
 * control characters or surrounding whitespace is refused, so the host shown is the host opened.
 */
export function parseMcpElicitationUrl(
  raw: unknown,
): { readonly url: string; readonly host: string } | undefined {
  if (typeof raw !== "string" || raw !== raw.trim() || /[\u0000-\u001f\u007f]/u.test(raw)) {
    return undefined;
  }
  // Read before the parser, which can take extra slashes and what follows as the authority.
  const authority = /^https?:\/\/([^/?#]+)/iu.exec(raw)?.[1];
  if (authority === undefined || authority.includes("@")) return undefined;
  const url = URL.parse(raw);
  if (
    url === null ||
    url.username !== "" ||
    url.password !== "" ||
    (url.protocol !== "https:" && !listensOnLoopback(url.hostname))
  ) {
    return undefined;
  }
  return { url: url.href, host: url.host };
}
