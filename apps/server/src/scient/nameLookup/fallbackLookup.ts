// oxlint-disable effecttsgo/global-timers -- a socket's lookup function is a Node callback boundary.
import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";

export type Addresses = ReadonlyArray<NodeDns.LookupAddress>;

const LOOPBACK: Addresses = [
  { address: "127.0.0.1", family: 4 },
  { address: "::1", family: 6 },
];

/** Some networks drop IPv6 questions; an IPv4 answer waits this long for one, not for its timeout. */
const IPV6_GRACE_MS = 300;

/**
 * Asks the computer's own DNS servers itself, without the operating system's lookup service.
 * Knows nothing of the hosts file, `.local` names or a VPN's per-domain servers.
 */
export const askConfiguredServers = async (
  host: string,
  // A resolver reads the servers when it is made, and they change with the network.
  resolver: Pick<
    NodeDns.promises.Resolver,
    "resolve4" | "resolve6" | "cancel"
  > = new NodeDns.promises.Resolver({ timeout: 2_000, tries: 2 }),
): Promise<Addresses> => {
  const v6 = resolver.resolve6(host).then(
    (found) => found.map((address) => ({ address, family: 6 })),
    () => [],
  );
  const v4 = await resolver.resolve4(host).then(
    (found) => found.map((address) => ({ address, family: 4 })),
    (error: NodeJS.ErrnoException) => error,
  );
  if (v4 instanceof Error) {
    const addresses = await v6;
    if (addresses.length === 0) throw v4;
    return addresses;
  }
  const grace = new Promise<Addresses>((resolve) => setTimeout(resolve, IPV6_GRACE_MS, []));
  const inTime = await Promise.race([v6, grace]);
  resolver.cancel();
  // IPv4 first: these answers do not say whether the network carries IPv6.
  return [...v4, ...inTime];
};

/** What a caller may ask of the system beyond the name. */
export type SystemLookupOptions = Pick<NodeDns.LookupAllOptions, "hints" | "order">;
export type SystemLookup = (host: string, options: SystemLookupOptions) => Promise<Addresses>;

/**
 * The system's lookup in a process of its own, once per name at a time. A lookup it has not
 * finished within `limitMs` fails and the process is replaced, so stuck ones never pile up. The
 * others it was working on go to the new process and keep their own time limit.
 */
export const makeSystemLookup = (
  worker: {
    readonly lookup: (
      host: string,
      options: NodeDns.LookupAllOptions,
    ) => Promise<ReadonlyArray<NodeDns.LookupAddress>>;
    readonly close: () => void;
  },
  limitMs: number,
): SystemLookup => {
  const running = new Map<string, Promise<Addresses>>();
  // Counts the processes closed here, to tell a lookup that ended with one from one that failed.
  let closed = 0;
  return (host, { hints, order }) => {
    const key = JSON.stringify([host, hints, order]);
    const current = running.get(key);
    if (current !== undefined) return current;
    const lookup = new Promise<Addresses>((resolve, reject) => {
      let settled = false;
      let askedOf = closed;
      const settle = () => {
        settled = true;
        clearTimeout(limit);
        running.delete(key);
      };
      const limit = setTimeout(() => {
        settle();
        reject(
          Object.assign(new Error(`The system did not look ${host} up in time`), {
            code: "EAI_AGAIN",
          }),
        );
        // Another lookup may have replaced the stuck process already; the new one is not at fault.
        if (askedOf !== closed) return;
        closed++;
        worker.close();
      }, limitMs);
      const ask = () => {
        askedOf = closed;
        worker
          .lookup(host, {
            all: true,
            ...(hints === undefined ? {} : { hints }),
            ...(order === undefined ? {} : { order }),
          })
          .then(
            (addresses) => {
              // Too late: the name may already be under way again.
              if (settled) return;
              settle();
              resolve(addresses);
            },
            (error: { readonly workerEnded?: boolean }) => {
              if (settled) return;
              if (error.workerEnded && askedOf !== closed) return ask();
              settle();
              reject(error);
            },
          );
      };
      ask();
    });
    running.set(key, lookup);
    return lookup;
  };
};

/**
 * A socket's name lookup that keeps the operating system's answer when there is one, and asks
 * `direct` once the system has failed or stayed silent for `headStartMs`. A name neither knows
 * fails with the system's error; while the system is still working, it is waited for.
 */
export const makeFallbackLookup =
  (input: {
    readonly system: SystemLookup;
    readonly direct: (host: string) => Promise<Addresses>;
    readonly headStartMs: number;
  }): NodeNet.LookupFunction =>
  (host, options, callback) => {
    const wanted = { IPv4: 4, IPv6: 6 }[String(options.family)] ?? (Number(options.family) || 0);
    // Dropped once called: the system's lookup may go on, and must not hold on to the caller.
    let waiting: typeof callback | undefined = callback;
    const reply = (addresses: Addresses, first: NodeDns.LookupAddress) => {
      const answer = waiting;
      waiting = undefined;
      if (options.all === true) answer?.(null, [...addresses]);
      else answer?.(null, first.address, first.family);
    };

    // Node looks up the address a server listens on too, and an address is its own answer.
    const literal = { address: host, family: NodeNet.isIP(host) };
    if (literal.family !== 0) {
      queueMicrotask(() => reply([literal], literal));
      return;
    }

    let systemError: NodeJS.ErrnoException | undefined;
    let directFailed = false;
    let directAsked = false;
    const answer = (all: Addresses): boolean => {
      const addresses = all.filter(({ family }) => wanted === 0 || family === wanted);
      const [first] = addresses;
      if (waiting === undefined || first === undefined) return waiting === undefined;
      clearTimeout(headStart);
      reply(addresses, first);
      return true;
    };
    const failIfBothFailed = () => {
      const failed = waiting;
      if (failed === undefined || systemError === undefined || !directFailed) return;
      waiting = undefined;
      failed(systemError, "");
    };
    // DNS servers do not know `localhost`, and the stuck service does.
    const isLocalhost = host.toLowerCase() === "localhost";
    const askDirect = () => {
      if (waiting === undefined || directAsked) return;
      directAsked = true;
      clearTimeout(headStart);
      (isLocalhost ? Promise.resolve(LOOPBACK) : input.direct(host))
        .then(
          (addresses) => answer(options.order === "ipv6first" ? addresses.toReversed() : addresses),
          () => false,
        )
        .then((answered) => {
          if (answered) return;
          directFailed = true;
          failIfBothFailed();
        });
    };
    const headStart = setTimeout(askDirect, isLocalhost ? 0 : input.headStartMs);

    // Every family: concurrent lookups of one name share the system's answer.
    input.system(host, { hints: options.hints, order: options.order }).then(
      (addresses) => {
        if (answer(addresses)) return;
        systemError = Object.assign(new Error(`${host} has no address`), { code: "ENOTFOUND" });
        askDirect();
        failIfBothFailed();
      },
      (error: NodeJS.ErrnoException) => {
        systemError = error;
        askDirect();
        failIfBothFailed();
      },
    );
  };
