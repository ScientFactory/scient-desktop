import { describe, expect, it } from "vite-plus/test";

import { secretRequestDisplay, secretRequestPrivacyNote } from "./secretRequest.ts";

describe("Accounts secret cards", () => {
  it("say the key is kept in Accounts only for the Accounts tool's cards, and not kept otherwise", () => {
    const account = "turn-item:secret-request:thread-1:scient-account%3Aabc";
    const ordinary = "turn-item:secret-request:thread-1:scient-accountabc";
    expect(secretRequestPrivacyNote({ id: account })).toBe("Saved to Accounts");
    // A password card never says agents can read it: they use it, unseen. Real ids carry the
    // run before the request, encoded with it.
    const password = "turn-item:secret-request:thread-1:run-1%3Ascient-account%3Apassword%3Aabc";
    expect(secretRequestPrivacyNote({ id: password })).toBe("Saved · agents can use it");
    expect(secretRequestPrivacyNote({ id: "turn-item:secret-request:t:run-1%3Aother" })).toBe(
      "Stored securely, never shown to the agent",
    );
    expect(secretRequestDisplay({ id: account, secretStatus: "saved" }, "local")).toMatchObject({
      label: "Saved to Accounts",
    });
    expect(secretRequestPrivacyNote({ id: ordinary })).toBe(
      "Stored securely, never shown to the agent",
    );
    expect(secretRequestDisplay({ id: ordinary, secretStatus: "saved" }, "local")).toMatchObject({
      label: "Sent to this agent only, not kept in Accounts",
    });
  });
});
