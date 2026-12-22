// oxlint-disable effecttsgo/global-timers -- a socket's lookup function is a Node callback boundary.
import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";

export type Addresses = ReadonlyArray<NodeDns.LookupAddress>;

const LOOPBACK: Addresses = [
  { address: "127.0.0.1", family: 4 },
  { address: "::1", family: 6 },
];

/**
 * Asks the computer's own DNS servers itself, without the operating system's lookup service.
 * Knows nothing of the hosts file, `.local` names or a VPN's per-domain servers.
 */
export const askConfiguredServers = async (host: string): Promise<Addresses> => {
  // A resolver reads the servers when it is made, and they change with the network.
  const resolver = new NodeDns.promises.Resolver({ timeout: 2_000, tries: 2 });
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  // IPv4 first: these answers do not say whether the network carries IPv6.
  const addresses = [
    ...(v4.status === "fulfilled" ? v4.value : []).map((address) => ({ address, family: 4 })),
    ...(v6.status === "fulfilled" ? v6.value : []).map((address) => ({ address, family: 6 })),
  ];
  if (addresses.length === 0 && v4.status === "rejected") throw v4.reason;
  return addresses;
};

/**
 * A socket's name lookup that keeps the operating system's answer when there is one, and asks
 * `direct` once the system has failed or stayed silent for `headStartMs`. A name neither knows
 * fails with the system's error; while the system is still working, it is waited for.
 */
export const makeFallbackLookup =
  (input: {
    readonly system: NodeNet.LookupFunction;
    readonly direct: (host: string) => Promise<Addresses>;
    readonly headStartMs: number;
  }): NodeNet.LookupFunction =>
  (host, options, callback) => {
    const wanted = { IPv4: 4, IPv6: 6 }[String(options.family)] ?? (Number(options.family) || 0);
    const reply = (addresses: Addresses, first: NodeDns.LookupAddress) =>
      options.all === true
        ? callback(null, [...addresses])
        : callback(null, first.address, first.family);

    // Node looks up the address a server listens on too, and an address is its own answer.
    const literal = { address: host, family: NodeNet.isIP(host) };
    if (literal.family !== 0) {
      queueMicrotask(() => reply([literal], literal));
      return;
    }

    let settled = false;
    let systemError: NodeJS.ErrnoException | undefined;
    let directFailed = false;
    let directAsked = false;
    const answer = (all: Addresses): boolean => {
      const addresses = all.filter(({ family }) => wanted === 0 || family === wanted);
      const [first] = addresses;
      if (settled || first === undefined) return settled;
      settled = true;
      clearTimeout(headStart);
      reply(addresses, first);
      return true;
    };
    const failIfBothFailed = () => {
      if (settled || systemError === undefined || !directFailed) return;
      settled = true;
      callback(systemError, "");
    };
    // DNS servers do not know `localhost`, and the stuck service does.
    const isLocalhost = host.toLowerCase() === "localhost";
    const askDirect = () => {
      if (settled || directAsked) return;
      directAsked = true;
      clearTimeout(headStart);
      (isLocalhost ? Promise.resolve(LOOPBACK) : input.direct(host))
        .then(answer, () => false)
        .then((answered) => {
          if (answered) return;
          directFailed = true;
          failIfBothFailed();
        });
    };
    const headStart = setTimeout(askDirect, isLocalhost ? 0 : input.headStartMs);

    input.system(host, { ...options, all: true }, (error, addresses) => {
      if (error === null && Array.isArray(addresses) && answer(addresses)) return;
      systemError =
        error ?? Object.assign(new Error(`${host} has no address`), { code: "ENOTFOUND" });
      askDirect();
      failIfBothFailed();
    });
  };
