import * as NodeTls from "node:tls";

/**
 * Whether a connection came in through the organization network listener, the server's only TLS
 * listener. Its peer was not given the session in the clear, so it may sit on any address.
 */
export const isOrganizationNetworkConnection = (socket: unknown): boolean =>
  socket instanceof NodeTls.TLSSocket;
