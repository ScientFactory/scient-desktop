import { expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

it("returns to the dev app's own scheme", () => {
  expect(providerAuthReturnUrl("scient-next-dev://app/welcome?code=secret#agents:machine-id")).toBe(
    "scient-next-dev://app/welcome#agents:machine-id",
  );
});

// Security: an auth return must land only on Scient's own app route.
it.each([
  "scient://attacker/welcome",
  "scient://app:123/welcome",
  "scient://app/auth/callback",
  "scient://user@ app/welcome",
  "scient://app/welcome/../evil",
  // Upstream T3's desktop scheme and hosted origin belong to another product.
  "t3code://app/welcome",
  "t3code-dev://app/welcome",
  "https://app.t3.codes/welcome",
])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
