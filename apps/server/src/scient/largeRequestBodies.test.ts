import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { largeRequestBodyLayer } from "./largeRequestBodies.ts";

const conversation = "/api/scient/conversation-export/v1/export";
const file = "/api/scient/word-export/v1/file";
const page = "/api/scient/sources/pages/save";
const other = "/api/scient/word-export/v1/tool";
const readLength = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* request.text;
  return HttpServerResponse.text(String(body.length));
});

describe("Scient large request bodies", () => {
  it("accepts 8 MiB of PNG base64 on each large route and rejects oversized bodies before the handler", async () => {
    const routes = Layer.mergeAll(
      HttpRouter.add("POST", conversation, readLength),
      HttpRouter.add("POST", file, readLength),
      HttpRouter.add("POST", page, readLength),
      HttpRouter.add("POST", other, readLength),
      largeRequestBodyLayer,
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    try {
      const valid = "A".repeat(11_184_812);
      for (const path of [conversation, file, page]) {
        const response = await handler(
          new Request(`http://localhost${path}`, { method: "POST", body: valid }),
        );
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.text()).toBe(String(valid.length));
        const rejected = await handler(
          new Request(`http://localhost${path}`, {
            method: "POST",
            body: "tiny",
            headers: { "content-length": String(12 * 1024 * 1024 + 1) },
          }),
        );
        expect(rejected.status).toBe(413);
      }
      const unaffected = await handler(
        new Request(`http://localhost${other}`, {
          method: "POST",
          body: "tiny",
          headers: { "content-length": String(12 * 1024 * 1024 + 1) },
        }),
      );
      expect(unaffected.status).toBe(200);
    } finally {
      await dispose();
    }
  });
});
