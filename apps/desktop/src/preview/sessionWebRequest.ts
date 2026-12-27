/**
 * The one owner of a browser session's `webRequest` listeners: Electron keeps one per event, and a
 * second registration silently replaces the first. While a session has any, its pages send their
 * requests past its extensions, so one that runs extensions keeps none (`answerWithRules`).
 */
import type { RequestRule } from "./sessionRequestRules.ts";

type Details = Electron.OnBeforeRequestListenerDetails;
type Respond = (response: Electron.CallbackResponse) => void;

export type BeforeRequestSession = Pick<Electron.Session, "webRequest">;

interface Tunnel {
  readonly urls: ReadonlyArray<string>;
  readonly handle: (details: Details, respond: Respond) => void;
  /** The same, for a session whose extensions answer its requests. */
  readonly rules: ReadonlyArray<RequestRule>;
}
interface Watch {
  readonly urls: ReadonlyArray<string>;
  readonly look: (details: Details) => void;
}

const tunnels = new WeakMap<object, Tunnel>();
const watches = new WeakMap<object, Set<Watch>>();

interface Ruled {
  readonly apply: (rules: ReadonlyArray<RequestRule>) => Promise<void>;
  /** Registers the session's listeners as they now should be. */
  readonly listen: () => void;
  /** The arrangement ended by itself: rules could not be given. */
  readonly lost: (cause: unknown) => void;
}
const ruled = new WeakMap<object, Ruled>();
const applying = new WeakMap<object, Promise<void>>();

const unspecified = (url: string) => {
  const host = URL.parse(url)?.hostname;
  return host === "0.0.0.0" || host === "[::]";
};

function listenToRequests(session: BeforeRequestSession) {
  const tunnel = tunnels.get(session);
  const looking = [...(watches.get(session) ?? [])];
  if (ruled.has(session) || (!tunnel && looking.length === 0)) {
    session.webRequest.onBeforeRequest(null);
    return;
  }
  session.webRequest.onBeforeRequest(
    { urls: [...new Set([...(tunnel?.urls ?? []), ...looking.flatMap((watch) => watch.urls)])] },
    (details, respond) => {
      for (const watch of looking) {
        try {
          watch.look(details);
        } catch {
          // A watcher only looks; its failure never holds a request up.
        }
      }
      if (tunnel && unspecified(details.url)) tunnel.handle(details, respond);
      else respond({});
    },
  );
}

/**
 * Re-registers the session's listener after a change; one Electron refuses (a pattern it can't
 * parse) is undone, and the listener as it was is registered again before the error goes on.
 */
function change(session: BeforeRequestSession, apply: () => void, undo: () => void) {
  apply();
  try {
    listenToRequests(session);
  } catch (error) {
    undo();
    listenToRequests(session);
    throw error;
  }
}

/** The loopback tunnel's redirect for a session, or none. Settles once it is in force. */
export function setTunnelBeforeRequest(
  session: BeforeRequestSession,
  tunnel: Tunnel | null,
): Promise<void> {
  const before = tunnels.get(session);
  const set = (next: Tunnel | null | undefined) =>
    next ? tunnels.set(session, next) : tunnels.delete(session);
  change(
    session,
    () => set(tunnel),
    () => set(before),
  );
  return giveRules(session);
}

/**
 * Looks at the session's requests to `urls` (never answers them) until the returned stop. The
 * listener is shared: a watcher sees others' requests too, and checks each one's destination.
 * Throws, registering nothing, when Electron refuses one of `urls`, and in a session whose
 * extensions answer its requests: nothing there shows Scient a request.
 */
export function watchBeforeRequest(
  session: BeforeRequestSession,
  urls: ReadonlyArray<string>,
  look: (details: Details) => void,
) {
  if (ruled.has(session)) throw new Error("This session's requests go to its extensions");
  const watch: Watch = { urls, look };
  const set = () => watches.get(session) ?? new Set<Watch>();
  change(
    session,
    () => watches.set(session, set().add(watch)),
    () => set().delete(watch),
  );
  return () => {
    set().delete(watch);
    listenToRequests(session);
  };
}

type RequestHeaders = Record<string, string>;
interface HeaderRewrite {
  readonly urls: ReadonlyArray<string>;
  /** The headers to send, or undefined to leave them as they are. */
  readonly rewrite: (
    details: Electron.OnBeforeSendHeadersListenerDetails,
    headers: RequestHeaders,
  ) => RequestHeaders | undefined;
  /** The same, for a session whose extensions answer its requests. */
  readonly rules: ReadonlyArray<RequestRule>;
}
const headerRewrites = new WeakMap<object, ReadonlyArray<HeaderRewrite>>();

function listenToHeaders(
  session: BeforeRequestSession,
  rewrites: ReadonlyArray<HeaderRewrite>,
): void {
  if (ruled.has(session) || rewrites.length === 0) {
    session.webRequest.onBeforeSendHeaders(null);
    return;
  }
  session.webRequest.onBeforeSendHeaders(
    { urls: [...new Set(rewrites.flatMap((entry) => entry.urls))] },
    (details, respond) => {
      let headers = details.requestHeaders;
      for (const entry of rewrites) {
        try {
          headers = entry.rewrite(details, headers) ?? headers;
        } catch {
          // One participant's failure keeps the headers as they were; the request still goes.
        }
      }
      respond(headers === details.requestHeaders ? {} : { requestHeaders: headers });
    },
  );
}

/** Rewrites the headers of the session's requests until the returned stop. */
export function rewriteRequestHeaders(session: BeforeRequestSession, entry: HeaderRewrite) {
  const set = (next: ReadonlyArray<HeaderRewrite>) => {
    // Electron keeps its listener when it refuses a filter, so the list changes only afterwards.
    listenToHeaders(session, next);
    headerRewrites.set(session, next);
    void giveRules(session);
  };
  set([...(headerRewrites.get(session) ?? []), entry]);
  return () => set((headerRewrites.get(session) ?? []).filter((other) => other !== entry));
}

/** What an outcome watcher reads of a request; a failed one has no status. */
interface RequestOutcome {
  readonly id: number;
  readonly url: string;
  readonly method: string;
  readonly webContentsId?: number | undefined;
  readonly statusCode?: number;
}
export interface OutcomeSession {
  readonly webRequest: {
    onCompleted(filter: { urls: string[] }, listener: (details: RequestOutcome) => void): void;
    onErrorOccurred(filter: { urls: string[] }, listener: (details: RequestOutcome) => void): void;
  };
}
interface OutcomeWatch {
  readonly urls: ReadonlyArray<string>;
  readonly look: (details: RequestOutcome) => void;
}
const outcomeWatches = new WeakMap<object, ReadonlyArray<OutcomeWatch>>();

/** Looks at how the session's requests end, answered or failed, for as long as it lives. */
export function watchRequestOutcomes(session: OutcomeSession, watch: OutcomeWatch) {
  outcomeWatches.set(session, [...(outcomeWatches.get(session) ?? []), watch]);
  listenToOutcomes(session);
}

function listenToOutcomes(session: OutcomeSession) {
  const watching = outcomeWatches.get(session) ?? [];
  if (ruled.has(session) || watching.length === 0) {
    for (const event of ["onCompleted", "onErrorOccurred"] as const)
      (session.webRequest[event] as unknown as (listener: null) => void)(null);
    return;
  }
  const urls = [...new Set(watching.flatMap((entry) => entry.urls))];
  const look = (details: RequestOutcome) => {
    for (const entry of watching) {
      try {
        entry.look(details);
      } catch {
        // A watcher only looks.
      }
    }
  };
  session.webRequest.onCompleted({ urls }, look);
  session.webRequest.onErrorOccurred({ urls }, look);
}

const rulesOf = (session: object): ReadonlyArray<RequestRule> => [
  ...(headerRewrites.get(session) ?? []).flatMap((entry) => entry.rules),
  ...(tunnels.get(session)?.rules ?? []),
];

/**
 * Gives a ruled session Scient's rules as they are now, one change at a time. Rules that can't be
 * given end the arrangement: Scient's listeners come back, and the extensions lose the requests.
 */
function giveRules(session: object): Promise<void> {
  const entry = ruled.get(session);
  if (!entry) return Promise.resolve();
  const given = (applying.get(session) ?? Promise.resolve())
    .then(() => (ruled.get(session) === entry ? entry.apply(rulesOf(session)) : undefined))
    .catch((cause: unknown) => {
      if (ruled.get(session) !== entry) return;
      ruled.delete(session);
      entry.listen();
      entry.lost(cause);
    });
  applying.set(session, given);
  return given;
}

/**
 * From now until the returned stop, the session's extensions answer its requests, and `apply`
 * carries Scient's own rules to them, now and whenever they change. Rejects, changing nothing, when
 * the first rules can't be given. `lost` is told when later ones can't: the listeners are back by
 * then, and the extensions have lost the requests.
 */
export async function answerWithRules(
  session: BeforeRequestSession & OutcomeSession,
  apply: Ruled["apply"],
  lost: Ruled["lost"] = () => {},
): Promise<() => void> {
  // The listeners stay until the rules in force are the ones of this moment: a participant may
  // change while rules are on their way, and nothing else would answer for it meanwhile.
  for (let given: string | undefined; ;) {
    const rules = rulesOf(session);
    if (JSON.stringify(rules) === given) break;
    await apply(rules);
    given = JSON.stringify(rules);
  }
  const listen = () => {
    listenToRequests(session);
    listenToHeaders(session, headerRewrites.get(session) ?? []);
    if (outcomeWatches.has(session)) listenToOutcomes(session);
  };
  const entry: Ruled = { apply, listen, lost };
  ruled.set(session, entry);
  listen();
  return () => {
    if (ruled.get(session) !== entry) return;
    ruled.delete(session);
    listen();
  };
}
