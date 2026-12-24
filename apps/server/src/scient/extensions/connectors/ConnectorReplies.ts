/** Agent-facing MCP replies. A hosted service's HTTP authentication challenge stays on the server. */
import * as Stream from "effect/Stream";

import type { ConnectorForwardRequest, ConnectorForwardResponse } from "../ExtensionsServices.ts";
import {
  agentErrorJson,
  type DiscoveryRequest,
  discoveryRequestOf,
  unavailableDiscoveryAnswer,
} from "./ConnectorDiscovery.ts";
import { requestIdToken } from "./ConnectorRedaction.ts";

/** A Scient JSON-RPC error answering the agent's request. */
export const errorMessageFor = (body: Uint8Array | undefined, message: string): string =>
  agentErrorJson(
    {
      idToken: body === undefined ? "null" : requestIdToken(new TextDecoder().decode(body)),
      modern: discoveryRequestOf(body)?.modern === true,
    },
    message,
  );

/** Whether a redacted payload is the response to the agent's request `idToken`. */
export const answers = (document: string, idToken: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(document);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      !("method" in parsed) &&
      ("result" in parsed || "error" in parsed) &&
      requestIdToken(document) === idToken
    );
  } catch {
    return false;
  }
};

/** Standard MCP CallToolResult with isError: true for valid tool calls hitting an unavailable connector. */
const toolCallErrorJson = (
  parsed: DiscoveryRequest | undefined,
  message: string,
): string | undefined => {
  if (parsed?.method !== "tools/call" || parsed.idToken === undefined) return undefined;
  return `{"jsonrpc":"2.0","id":${parsed.idToken},"result":${JSON.stringify({
    ...(parsed.modern ? { resultType: "complete" } : {}),
    content: [{ type: "text", text: message }],
    isError: true,
  })}}`;
};

/** Discovery has the same wire format whether a connector is unavailable or a local session ended. */
const discoveryResponse = (
  parsed: DiscoveryRequest | undefined,
  message: string,
  modern: boolean,
): ConnectorForwardResponse | undefined => {
  const answer = unavailableDiscoveryAnswer(parsed, message, modern);
  if (answer === undefined) return undefined;
  return answer.status === 202
    ? { status: 202, headers: {}, body: Stream.empty }
    : jsonResponse(answer.json, answer.status);
};

const jsonResponse = (json: string, status = 200): ConnectorForwardResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: Stream.make(new TextEncoder().encode(json)),
});

interface RefusalOptions {
  /** What a GET or DELETE gets; a POST gets a JSON-RPC answer. */
  readonly status: number;
  readonly error: string;
  /** Whether the service is known to speak MCP 2026-07-28. */
  readonly modern?: boolean | undefined;
  /** Answer a tool call with an MCP `CallToolResult` instead of a JSON-RPC error. */
  readonly asToolResult?: boolean;
}

/**
 * A server-owned refusal, never HTTP 401 (it would start OAuth against Scient): POST gets a
 * JSON-RPC error, GET/DELETE `status` with JSON. Discovery meets an empty server instead, so one
 * unavailable connector never fails an agent's whole session.
 */
export const refusal = (
  request: Pick<ConnectorForwardRequest, "method" | "body">,
  message: string,
  options: RefusalOptions,
): ConnectorForwardResponse => {
  if (request.method !== "POST")
    return jsonResponse(JSON.stringify({ error: options.error, message }), options.status);
  const parsed = discoveryRequestOf(request.body);
  const discovery = discoveryResponse(parsed, message, options.modern === true);
  if (discovery !== undefined) return discovery;
  const toolError =
    options.asToolResult === true || parsed?.modern === true
      ? toolCallErrorJson(parsed, message)
      : undefined;
  return jsonResponse(toolError ?? errorMessageFor(request.body, message));
};

/**
 * Confirmed vendor credential or scope refusal: discovery completes quietly with an empty server
 * (live status is published to Extensions and the thread indicator), and tool calls get an
 * actionable result.
 */
export const credentialRefusal = (
  request: Pick<ConnectorForwardRequest, "method" | "body">,
  message: string,
  modern: boolean,
): ConnectorForwardResponse =>
  refusal(request, message, {
    status: 403,
    error: "connector_unavailable",
    modern,
    asToolResult: true,
  });

export const connectorUnavailableResponse = (
  request: Pick<ConnectorForwardRequest, "method" | "body">,
  message: string,
  modern = false,
): ConnectorForwardResponse =>
  refusal(request, message, {
    status: 403,
    error: "connector_unavailable",
    modern,
  });

const sessionNotFound = jsonResponse(
  JSON.stringify({
    error: "session_not_found",
    message: "This MCP session does not exist for this agent session. Initialize a new one.",
  }),
  404,
);

/** Some agents end the whole turn on a 404. A stopped local server still answers discovery. */
export const sessionGoneResponse = (
  body: Uint8Array | undefined,
  stopped: string | undefined,
): ConnectorForwardResponse =>
  stopped === undefined
    ? sessionNotFound
    : (discoveryResponse(discoveryRequestOf(body), stopped, false) ?? sessionNotFound);
