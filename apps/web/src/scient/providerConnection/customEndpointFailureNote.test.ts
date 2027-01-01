import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { customEndpointFailureNote } from "./customEndpointFailureNote";

it.each(["environment", "claude-settings"] as const)(
  "identifies the configured endpoint without claiming delivery (%s)",
  (source) => {
    const origin = "https://gateway.example.test";
    const note = customEndpointFailureNote({ customEndpoint: { origin, source } }, mSource);
    expect(note).toContain(origin);
    expect(note).toContain("ANTHROPIC_BASE_URL");
    expect(note).toContain(source === "environment" ? "host environment" : "Claude’s settings");
    expect(note).not.toMatch(/went to|this computer/i);
  },
);
