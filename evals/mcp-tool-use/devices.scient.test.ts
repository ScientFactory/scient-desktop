// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeZlib from "node:zlib";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeDeviceTools } from "./devices.ts";
import { buildBase, t3SystemAppend } from "./run.ts";

const MAC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const IPHONE = "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB";
const world = {
  devices: [
    {
      hostId: MAC,
      id: IPHONE,
      name: "Acme iPhone",
      platform: "ios",
      version: "iOS 26.0",
      booted: true,
      physical: false,
    },
  ],
  deviceHosts: { [MAC]: "build-mac" },
};
const capture = JSON.parse(
  NodeZlib.gunzipSync(
    NodeFS.readFileSync(new URL("./templates/claude.json.gz", import.meta.url)),
  ).toString(),
).request.provider_native;
const model = "claude-opus-5-5";
const base = buildBase(capture, { model, keepUserInstructions: false });

/** agent-device 0.21.31's snapshot-runtime-binding refusal, with the CLI's default hint. */

const SPARE_MAC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SPARE_PHONE = "DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD";
const twoMacs = {
  devices: [
    ...world.devices,
    { ...world.devices[0]!, hostId: SPARE_MAC, id: SPARE_PHONE, name: "Acme Spare iPhone" },
  ],
  deviceHosts: { ...world.deviceHosts, [SPARE_MAC]: "spare-mac" },
};
const deviceTools = (extra: object) =>
  makeDeviceTools(
    { ...twoMacs, ...extra } as Parameters<typeof makeDeviceTools>[0],
    base.environment,
  );

it.effect("denies every device tool with T3's own error when agent device access is off", () =>
  Effect.gen(function* () {
    const tools = yield* deviceTools({ deviceAgentAccess: false });
    for (const [name, input] of [
      ["device_list", {}],
      ["device_open", { hostId: MAC, deviceId: IPHONE }],
      ["device_screenshot", {}],
      ["device_close", {}],
    ] as const) {
      const result = yield* tools.call(name, input);
      assert.isTrue(result.isError, name);
      // Refs before typed screenshot errors print their generic screenshot failure instead, and
      // later refs may add how to turn access on.
      const denied = result.text.startsWith(
        "Agent device access is turned off for this environment.",
      );
      assert.isTrue(
        denied || (name === "device_screenshot" && result.text === "Device screenshot failed."),
        `${name}: ${result.text}`,
      );
    }
    // T3 drops its device text for a thread without the capability, on refs that have it.
    assert.include(t3SystemAppend(model), "## Scient devices");
    assert.notInclude(t3SystemAppend(model, false), "## Scient devices");
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
