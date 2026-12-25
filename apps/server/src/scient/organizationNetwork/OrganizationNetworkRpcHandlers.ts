import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import { WS_METHODS, WsServerManagementRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { ScientRpcHandlerSubset, ScientRpcObservers } from "../ScientRpcObservers.ts";
import { OrganizationNetworkListener } from "./OrganizationNetworkListener.ts";

/** Servers composed without the listener (tests, older layers) report it off. */
const OFF: OrganizationNetworkStatus = { state: "off", port: 0, addresses: [] };

export const makeOrganizationNetworkRpcHandlers = ({
  observeRpcStream,
}: Pick<ScientRpcObservers, "observeRpcStream">) =>
  ({
    [WS_METHODS.organizationNetworkStatus]: (_input) =>
      observeRpcStream(
        WS_METHODS.organizationNetworkStatus,
        Stream.unwrap(
          Effect.serviceOption(OrganizationNetworkListener).pipe(
            Effect.map(
              Option.match({
                onNone: () => Stream.make(OFF),
                onSome: (listener) => listener.status,
              }),
            ),
          ),
        ),
        { "rpc.aggregate": "auth" },
      ),
  }) satisfies ScientRpcHandlerSubset<
    typeof WsServerManagementRpcGroup,
    typeof WS_METHODS.organizationNetworkStatus
  >;
