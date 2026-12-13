import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  contactedRegistryRequest,
  makeMetadataRequest,
  METADATA_USER_AGENT,
  registryContactEmail,
  setRegistryContactEmail,
} from "./metadataHttp.ts";
import { startHttpTransport, truncateHttpResponse } from "./nodeHttpResponse.testkit.ts";

afterEach(() => setRegistryContactEmail(null));

const agent = { "User-Agent": METADATA_USER_AGENT };

describe("registry contact", () => {
  it("sends the contact email only to Crossref and OpenAlex, and nothing when unset", () => {
    const crossref = new URL("https://api.crossref.org/works/10.1000%2Fx");
    expect(contactedRegistryRequest(crossref, agent)).toEqual({ url: crossref, headers: agent });

    setRegistryContactEmail("ada@example.org");
    expect(registryContactEmail()).toBe("ada@example.org");
    const contacted = contactedRegistryRequest(crossref, agent);
    expect(contacted.url.searchParams.get("mailto")).toBe("ada@example.org");
    expect(contacted.headers["User-Agent"]).toMatch(
      /^Scient\/\d+\.\d+\.\d+ \(.*; mailto:ada@example\.org\)$/u,
    );
    expect(
      contactedRegistryRequest(
        new URL("https://api.openalex.org/works/W1"),
        agent,
      ).url.searchParams.get("mailto"),
    ).toBe("ada@example.org");

    for (const other of ["https://doi.org/10.1000/x", "https://eutils.ncbi.nlm.nih.gov/x"]) {
      const request = contactedRegistryRequest(new URL(other), agent);
      expect(request.url.href).toBe(other);
      expect(request.headers).toBe(agent);
    }
  });
});

describe("metadata HTTP completion", () => {
  it.each([200, 302])(
    "rejects a truncated HTTP %s body before returning or following it",
    async (status) => {
      await using fixture = await startHttpTransport((request, response) => {
        request.resume();
        if (request.url === "/truncated") {
          if (status === 302) response.setHeader("Location", "https://registry.example/complete");
          truncateHttpResponse(response, status);
        } else response.end("complete");
      });
      const request = makeMetadataRequest(fixture.send);

      await expect(request(new URL("https://registry.example/truncated"), agent)).rejects.toThrow();
      expect(fixture.targets).toHaveLength(1);
      expect(await request(new URL("https://registry.example/complete"), agent)).toMatchObject({
        status: 200,
        body: "complete",
      });
    },
  );

  it("bounds an HTTP 200 body even when it will be discarded", async () => {
    await using fixture = await startHttpTransport((request, response) => {
      request.resume();
      response.writeHead(200).end("too many bytes");
    });
    const request = makeMetadataRequest(fixture.send);

    await expect(
      request(new URL("https://registry.example/oversized"), agent, { maxBytes: 8 }),
    ).rejects.toThrow(/too much data/);
  });

  it("follows complete HTTPS redirects and still refuses plain HTTP before opening a socket", async () => {
    await using fixture = await startHttpTransport((request, response) => {
      request.resume();
      if (request.url === "/redirect") {
        response.writeHead(302, { Location: "https://registry.example/complete" }).end("redirect");
      } else response.end("complete");
    });
    const request = makeMetadataRequest(fixture.send);
    await expect(request(new URL("http://registry.example/complete"), agent)).rejects.toThrow(
      /HTTPS/,
    );
    expect(fixture.targets).toEqual([]);
    const response = await request(new URL("https://registry.example/redirect"), agent);
    expect(response).toMatchObject({ status: 200, body: "complete" });
    expect(response.url.href).toBe("https://registry.example/complete");
  });

  it("keeps an API key on the registry's origin and drops it on a redirect to another port or host", async () => {
    const received = new Map<string, Readonly<Record<string, string | string[] | undefined>>>();
    await using fixture = await startHttpTransport((request, response) => {
      request.resume();
      received.set(request.url ?? "", request.headers);
      if (request.url === "/same") {
        response.writeHead(302, { Location: "https://registry.example/other" }).end();
      } else if (request.url === "/other") {
        response.writeHead(302, { Location: "https://registry.example:8443/port" }).end();
      } else if (request.url === "/port") {
        response.writeHead(302, { Location: "https://mirror.example/final" }).end();
      } else response.end("complete");
    });
    const request = makeMetadataRequest(fixture.send);
    const response = await request(new URL("https://registry.example/same"), {
      ...agent,
      Accept: "application/json",
      "x-api-key": "secret",
    });
    expect(response).toMatchObject({ status: 200, body: "complete" });
    expect(received.get("/other")?.["x-api-key"]).toBe("secret");
    expect(received.get("/port")?.["x-api-key"]).toBeUndefined();
    expect(received.get("/final")?.["x-api-key"]).toBeUndefined();
    expect(received.get("/final")?.["user-agent"]).toBe(METADATA_USER_AGENT);
    expect(received.get("/final")?.accept).toBe("application/json");
  });
});

it("shares Crossref capacity across DOI redirects and direct lookups, dropping expired requests", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await using fixture = await startHttpTransport((req, res) => {
    req.resume();
    if (req.url === "/doi") res.writeHead(302, { Location: "https://api.crossref.org/work" }).end();
    else if (req.url === "/work") {
      started.resolve();
      void finish.promise.then(() => res.end("resolved"));
    } else if (req.url === "/again")
      res.writeHead(302, { Location: "https://api.crossref.org/final" }).end();
    else res.end("direct");
  });
  const request = makeMetadataRequest(fixture.send);
  const resolving = request(new URL("https://doi.org/doi"), agent);
  await started.promise;
  try {
    await expect(
      request(new URL("https://api.crossref.org/expired"), agent, { deadlineMs: 25 }),
    ).rejects.toThrow(/timed out/);
  } finally {
    finish.resolve();
    await resolving;
  }
  expect((await request(new URL("https://api.crossref.org/again"), agent)).body).toBe("direct");
  expect(fixture.targets.map((url) => url.pathname)).toEqual(["/doi", "/work", "/again", "/final"]);
});
