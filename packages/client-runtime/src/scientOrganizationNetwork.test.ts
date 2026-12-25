import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import { describe, expect, it } from "vite-plus/test";

import { resolveAdvertisedEndpointPairingUrl, selectPairingEndpoint } from "./environmentAccess.ts";
import {
  isOrganizationNetworkEndpoint,
  organizationNetworkEndpoints,
  withOrganizationNetworkEndpoints,
} from "./scientOrganizationNetwork.ts";

const FINGERPRINT = "ab".repeat(32);
const HOSTED_APP = "https://app.example.com";
const listening: OrganizationNetworkStatus = {
  state: "listening",
  port: 3443,
  certificateFingerprint: FINGERPRINT,
  addresses: ["192.0.2.10", "10.8.0.4"],
};

describe("organizationNetworkEndpoints", () => {
  it("lists one address per interface, and only while the listener is up", () => {
    const endpoints = organizationNetworkEndpoints(listening);

    expect(endpoints.map((endpoint) => endpoint.httpBaseUrl)).toEqual([
      "https://192.0.2.10:3443/",
      "https://10.8.0.4:3443/",
    ]);
    expect(endpoints.every(isOrganizationNetworkEndpoint)).toBe(true);
    expect(endpoints[0]).toMatchObject({
      label: "Organization network",
      certificateFingerprint: FINGERPRINT,
      wsBaseUrl: "wss://192.0.2.10:3443/",
    });

    const notUp: ReadonlyArray<OrganizationNetworkStatus | null> = [
      null,
      { state: "off", port: 3443, addresses: ["192.0.2.10"] },
      {
        state: "failed",
        port: 3443,
        addresses: ["192.0.2.10"],
        message: "Port 3443 is already in use on this computer.",
      },
    ];
    for (const status of notUp) expect(organizationNetworkEndpoints(status)).toEqual([]);
  });

  it("makes pairing links that go to the address and name its certificate beside the code", () => {
    const [endpoint] = organizationNetworkEndpoints(listening);
    const url = new URL(resolveAdvertisedEndpointPairingUrl(endpoint!, "PAIRCODE", HOSTED_APP));

    expect(url.origin).toBe("https://192.0.2.10:3443");
    expect(url.pathname).toBe("/pair");
    // Both ride in the fragment, which no request carries.
    expect(url.search).toBe("");
    expect(new URLSearchParams(url.hash.slice(1))).toEqual(
      new URLSearchParams({ token: "PAIRCODE", cert: FINGERPRINT }),
    );
  });
});

describe("withOrganizationNetworkEndpoints", () => {
  it("keeps the address a browser was served from as the first choice", () => {
    const endpoints = withOrganizationNetworkEndpoints(
      [],
      listening,
      undefined,
      "http://192.168.1.20:3773",
    );

    expect(endpoints).toHaveLength(3);
    expect(
      resolveAdvertisedEndpointPairingUrl(
        selectPairingEndpoint(endpoints)!,
        "PAIRCODE",
        HOSTED_APP,
      ),
    ).toBe("http://192.168.1.20:3773/pair#token=PAIRCODE");
  });
});
