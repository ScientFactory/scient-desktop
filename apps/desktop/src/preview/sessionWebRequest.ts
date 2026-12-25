/**
 * The one owner of a browser session's `webRequest` listeners: Electron keeps a single listener per
 * event, so a second registration silently replaces the first. A listener's filter covers every
 * participant's addresses, so each checks the request it is given.
 */
type Details = Electron.OnBeforeRequestListenerDetails;
type Respond = (response: Electron.CallbackResponse) => void;

export type BeforeRequestSession = Pick<Electron.Session, "webRequest">;

interface Tunnel {
  readonly urls: ReadonlyArray<string>;
  readonly handle: (details: Details, respond: Respond) => void;
}
interface Watch {
  readonly urls: ReadonlyArray<string>;
  readonly look: (details: Details) => void;
}

const tunnels = new WeakMap<object, Tunnel>();
const watches = new WeakMap<object, Set<Watch>>();

const unspecified = (url: string) => {
  const host = URL.parse(url)?.hostname;
  return host === "0.0.0.0" || host === "[::]";
};

function listen(session: BeforeRequestSession) {
  const tunnel = tunnels.get(session);
  const looking = [...(watches.get(session) ?? [])];
  if (!tunnel && looking.length === 0) {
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
    listen(session);
  } catch (error) {
    undo();
    listen(session);
    throw error;
  }
}

/** The loopback tunnel's redirect for a session, or none. */
export function setTunnelBeforeRequest(session: BeforeRequestSession, tunnel: Tunnel | null) {
  const before = tunnels.get(session);
  const set = (next: Tunnel | null | undefined) =>
    next ? tunnels.set(session, next) : tunnels.delete(session);
  change(
    session,
    () => set(tunnel),
    () => set(before),
  );
}

/**
 * Looks at the session's requests to `urls` (never answers them) until the returned stop. The
 * listener is shared: a watcher sees others' requests too, and checks each one's destination.
 * Throws, registering nothing, when Electron refuses one of `urls`.
 */
export function watchBeforeRequest(
  session: BeforeRequestSession,
  urls: ReadonlyArray<string>,
  look: (details: Details) => void,
) {
  const watch: Watch = { urls, look };
  const set = () => watches.get(session) ?? new Set<Watch>();
  change(
    session,
    () => watches.set(session, set().add(watch)),
    () => set().delete(watch),
  );
  return () => {
    set().delete(watch);
    listen(session);
  };
}

type RequestHeaders = Record<string, string>;
interface HeaderRewrite {
  /** Extensions rewrite first, so what a site needs from Scient (Google sign-in) is final. */
  readonly owner: "extension" | "browser";
  readonly urls: ReadonlyArray<string>;
  /** The headers to send, or undefined to leave them as they are. */
  readonly rewrite: (
    details: Electron.OnBeforeSendHeadersListenerDetails,
    headers: RequestHeaders,
  ) => RequestHeaders | undefined;
}
const headerRewrites = new WeakMap<object, ReadonlyArray<HeaderRewrite>>();

function listenToHeaders(
  session: BeforeRequestSession,
  rewrites: ReadonlyArray<HeaderRewrite>,
): void {
  if (rewrites.length === 0) {
    session.webRequest.onBeforeSendHeaders(null);
    return;
  }
  const inOrder = [
    ...rewrites.filter((entry) => entry.owner === "extension"),
    ...rewrites.filter((entry) => entry.owner === "browser"),
  ];
  session.webRequest.onBeforeSendHeaders(
    { urls: [...new Set(inOrder.flatMap((entry) => entry.urls))] },
    (details, respond) => {
      let headers = details.requestHeaders;
      for (const entry of inOrder) {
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
  const watching = [...(outcomeWatches.get(session) ?? []), watch];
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
  outcomeWatches.set(session, watching);
}
