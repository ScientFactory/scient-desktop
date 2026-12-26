import type { LocalBundleField } from "@t3tools/contracts/scient/extensions";
import { expect, it } from "vitest";

import type { MessageResolver } from "../../i18n/messages";
import { setupInput } from "./LocalSetupFields";

const resolve = (() => "unused") as MessageResolver;

const field = (key: string): LocalBundleField => ({
  key,
  type: "string",
  title: key,
  required: false,
  sensitive: false,
  multiple: false,
});

it("sends an emptied saved setting as an explicit clear, and no other empty answer", () => {
  const input = setupInput(
    [field("region"), field("label")],
    { region: { kind: "plain", value: "" }, label: { kind: "plain", value: "" } },
    resolve,
    new Set(["region"]),
  );
  // regression: both were left out, so the connector kept the region it had.
  expect(input).toEqual({ settings: { region: "" }, keys: {} });
});
