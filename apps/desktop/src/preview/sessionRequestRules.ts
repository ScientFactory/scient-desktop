/**
 * What Scient asks of a session's requests, written as a browser extension's rules (Chrome's
 * `declarativeNetRequest`): the form they take in a session whose extensions answer its requests.
 * See `sessionWebRequest.ts`.
 */
export interface RequestRule {
  readonly priority?: number;
  readonly action:
    | { readonly type: "block" }
    | { readonly type: "redirect"; readonly redirect: { readonly regexSubstitution: string } }
    | {
        readonly type: "modifyHeaders";
        readonly requestHeaders: ReadonlyArray<{
          readonly header: string;
          readonly operation: "set";
          readonly value: string;
        }>;
      };
  readonly condition: {
    readonly urlFilter?: string;
    readonly regexFilter?: string;
    readonly resourceTypes: ReadonlyArray<string>;
  };
}

const PAGES = ["main_frame", "sub_frame"];
/** Every kind of request over HTTP; a rule with no list leaves pages out. */
const HTTP_REQUESTS = [
  ...PAGES,
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "webtransport",
  "webbundle",
  "other",
];
const USER = "(?:[^/@]*@)?";
const REST = "((?:[:/?#].*)?)$";
/** `0.0.0.0` and `[::]`: this computer, whichever network the name was meant for. */
const UNSPECIFIED = "(?:0\\.0\\.0\\.0|\\[::\\])";
const LOOPBACK = "(?:localhost|[^/:@]*\\.localhost|\\[::1\\]|127\\.\\d+\\.\\d+\\.\\d+)";

const setHeaders = (headers: Readonly<Record<string, string>>) => ({
  type: "modifyHeaders" as const,
  requestHeaders: Object.entries(headers).map(([header, value]) => ({
    header,
    operation: "set" as const,
    value,
  })),
});

/** These headers on every page load of a secure address: HTTPS, and this computer over HTTP. */
export const securePageHeaderRules = (
  headers: Readonly<Record<string, string>>,
): ReadonlyArray<RequestRule> => [
  { action: setHeaders(headers), condition: { urlFilter: "|https://", resourceTypes: PAGES } },
  {
    action: setHeaders(headers),
    condition: {
      regexFilter: `^http://${USER}${LOOPBACK}(?::\\d+)?(?:[/?#]|$)`,
      resourceTypes: PAGES,
    },
  },
];

/** This User-Agent on every request to addresses that start with `prefix`. */
export const userAgentRule = (prefix: string, userAgent: string): RequestRule => ({
  action: setHeaders({ "user-agent": userAgent }),
  condition: { urlFilter: `|${prefix}`, resourceTypes: HTTP_REQUESTS },
});

/** The unspecified address goes to `localhost`; a WebSocket, which can't be redirected, is refused. */
export const unspecifiedAddressRules: ReadonlyArray<RequestRule> = [
  {
    priority: 2,
    action: { type: "redirect", redirect: { regexSubstitution: "\\1localhost\\2" } },
    condition: {
      regexFilter: `^(https?://${USER})${UNSPECIFIED}${REST}`,
      resourceTypes: HTTP_REQUESTS,
    },
  },
  {
    priority: 2,
    action: { type: "block" },
    condition: {
      regexFilter: `^wss?://${USER}${UNSPECIFIED}${REST}`,
      resourceTypes: ["websocket"],
    },
  },
];
