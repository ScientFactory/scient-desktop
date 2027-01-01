import type { ConnectorId, ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import * as Clock from "effect/Clock";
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

/** A mailbox found without a mail search is asked again after this, in case it gained one. */
const NO_SEARCH_RECHECK_MS = 10 * 60_000;

/**
 * Connected mail connectors as code sources: one search per look, only candidates kept. Accounts
 * lists these while building its snapshot, so mailboxes come from `listStored`: `list` reads
 * Accounts for key names and would wait on that very snapshot.
 */
export const mailboxCodeReader = (
  runtime: Pick<ConnectorRuntimeShape, "listStored" | "callForCodes">,
): ConnectedCodeReader => {
  /**
   * Mailboxes whose last read found no mail search, with the connector as it was then: named like
   * one, but Scient can't read it until the connector changes or a while has passed.
   */
  const noSearch = new Map<ConnectorId, { readonly updatedAt: string; readonly at: number }>();
  const mailboxes = runtime.listStored().pipe(
    Effect.map(({ connectors }) =>
      connectors.flatMap((connector) => {
        const kind = mailConnectorKind(connector);
        return kind === undefined ? [] : [{ connector, kind }];
      }),
    ),
  );
  const searchMissing = (connector: ConnectorSummary, now: number) => {
    const missing = noSearch.get(connector.connectorId);
    if (missing === undefined) return false;
    if (missing.updatedAt === connector.updatedAt && now - missing.at < NO_SEARCH_RECHECK_MS)
      return true;
    noSearch.delete(connector.connectorId);
    return false;
  };
  return {
    kind: "mailbox",
    sources: Effect.gen(function* () {
      const found = yield* mailboxes;
      const now = yield* Clock.currentTimeMillis;
      return found.map(({ connector, kind }) => ({
        id: sourceId(connector.connectorId),
        kind: "mailbox" as const,
        name: connector.displayName,
        state:
          kind === "unsupported" ||
          runtime.callForCodes === undefined ||
          searchMissing(connector, now)
            ? ("unsupported" as const)
            : connector.status === "connected"
              ? ("ready" as const)
              : ("needs-sign-in" as const),
      }));
    }),
    read: Effect.fn("Accounts.readMailboxCodes")(function* (id, look) {
      const mailbox = (yield* mailboxes).find(
        ({ connector }) => sourceId(connector.connectorId) === id,
      );
      const search = outlookCodeSearch(look);
      if (
        mailbox?.kind !== "outlook" ||
        mailbox.connector.status !== "connected" ||
        search === undefined ||
        !runtime.callForCodes
      )
        return undefined;
      const { connectorId } = mailbox.connector;
      const answer = yield* runtime.callForCodes({ connectorId, ...search });
      if (answer === undefined) return undefined;
      if (answer !== "missing-tool") {
        noSearch.delete(connectorId);
        return connectorMailCodes(answer.text, connectorId, look);
      }
      // The connector as the read left it, so the read's own status change doesn't count as one.
      const after = (yield* mailboxes).find(
        ({ connector }) => connector.connectorId === connectorId,
      );
      noSearch.set(connectorId, {
        updatedAt: (after ?? mailbox).connector.updatedAt,
        at: yield* Clock.currentTimeMillis,
      });
      return undefined;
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
