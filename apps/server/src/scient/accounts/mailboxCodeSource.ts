import type { ConnectorId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ConnectorRuntime, type ConnectorRuntimeShape } from "../extensions/ExtensionsServices.ts";
import { AccountsService } from "./AccountsService.ts";
import type { ConnectedCodeReader } from "./signIn/connectedCodeSources.ts";
import {
  connectorMailCodes,
  mailConnectorKind,
  outlookCodeSearch,
} from "./signIn/connectorMailCodes.ts";

const sourceId = (connectorId: ConnectorId) => `mailbox:${connectorId}`;

/** Connected mail connectors as code sources: one search per look, only candidates kept. */
export const mailboxCodeReader = (runtime: ConnectorRuntimeShape): ConnectedCodeReader => {
  /** Mailboxes whose last read found no mail search: named like one, but Scient can't read it. */
  const noSearch = new Set<ConnectorId>();
  const mailboxes = runtime.list().pipe(
    Effect.map(({ connectors }) =>
      connectors.flatMap((connector) => {
        const kind = mailConnectorKind(connector);
        return kind === undefined ? [] : [{ connector, kind }];
      }),
    ),
  );
  return {
    sources: mailboxes.pipe(
      Effect.map((found) =>
        found.map(({ connector, kind }) => ({
          id: sourceId(connector.connectorId),
          kind: "mailbox" as const,
          name: connector.displayName,
          state:
            kind === "unsupported" ||
            runtime.callForCodes === undefined ||
            noSearch.has(connector.connectorId)
              ? ("unsupported" as const)
              : connector.status === "connected"
                ? ("ready" as const)
                : ("needs-sign-in" as const),
        })),
      ),
    ),
    read: Effect.fn("Accounts.readMailboxCodes")(function* (id, look) {
      const mailbox = (yield* mailboxes).find(
        ({ connector }) => sourceId(connector.connectorId) === id,
      );
      const search = outlookCodeSearch(look);
      if (mailbox?.kind !== "outlook" || search === undefined || !runtime.callForCodes) return [];
      const { connectorId } = mailbox.connector;
      const answer = yield* runtime.callForCodes({ connectorId, ...search });
      if (answer === "missing-tool") noSearch.add(connectorId);
      else if (answer !== undefined) noSearch.delete(connectorId);
      return answer === undefined || answer === "missing-tool"
        ? []
        : connectorMailCodes(answer.text, connectorId, look);
    }),
  };
};

/** Offers connected mailboxes to Accounts, where the person turns each on for sign-in codes. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const accounts = yield* Effect.serviceOption(AccountsService);
    if (Option.isNone(accounts)) return;
    yield* accounts.value.registerCodeReader(mailboxCodeReader(yield* ConnectorRuntime));
  }),
);
