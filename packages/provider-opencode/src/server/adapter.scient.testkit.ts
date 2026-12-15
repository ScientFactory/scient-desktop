/**
 * Scient-owned helpers for OpenCode adapter tests.
 *
 * Scient counts a permission write only once OpenCode reads the rules back. T3's fakes return
 * session rows without the rules they were given, so `withPermissionReadback` makes a fake
 * report the rules last written to each session, as OpenCode does.
 */
export function withPermissionReadback<Client extends object>(client: Client): Client {
  const session = (client as { readonly session?: Record<string, unknown> }).session;
  if (session === undefined) return client;
  const written = new Map<string, unknown>();
  const get = session.get;
  const update = session.update;
  return {
    ...client,
    session: {
      ...session,
      update: async (input: { readonly sessionID: string; readonly permission?: unknown }) => {
        const result =
          typeof update === "function"
            ? await update(input)
            : { data: { id: input.sessionID, time: { created: 1, updated: 2 } } };
        if (input.permission !== undefined) written.set(input.sessionID, input.permission);
        return result;
      },
      get: async (input: { readonly sessionID: string }, ...rest: ReadonlyArray<unknown>) => {
        const read = (
          typeof get === "function"
            ? await get(input, ...rest)
            : { data: { id: input.sessionID, time: { created: 1, updated: 1 } } }
        ) as { readonly data?: object };
        if (!written.has(input.sessionID) || read?.data === undefined) return read;
        return { ...read, data: { ...read.data, permission: written.get(input.sessionID) } };
      },
    },
  } as Client;
}
