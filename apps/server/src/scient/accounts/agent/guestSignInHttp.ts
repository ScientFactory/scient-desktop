import { GuestSignInInput } from "@t3tools/contracts/scient/accounts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ByteSize from "effect/ByteSize";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import type { PrivateSignIns } from "./PrivateSignIns.ts";

// The guest page is served by this computer over its HTTPS tunnel. Never trust
// a referrer, cookie, or an authenticated browser session as a guest claim.
export const sameHost = (request: HttpServerRequest.HttpServerRequest) =>
  !!request.headers.host && request.headers.origin === "https://" + request.headers.host;

const decode = Schema.decodeUnknownEffect(GuestSignInInput);
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
export const guestSignInHttp = Effect.fn("Accounts.guestSignInHttp")(function* (
  signIns: PrivateSignIns,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!sameHost(request) || request.headers["content-type"]?.split(";")[0] !== "application/json")
    return HttpServerResponse.empty({ status: 403, headers });
  const input = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024)),
    Effect.flatMap(decode),
    Effect.option,
  );
  if (input._tag === "None") return HttpServerResponse.empty({ status: 400, headers });
  return HttpServerResponse.jsonUnsafe(yield* signIns.guest(input.value), { headers });
});
