// oxlint-disable effecttsgo/node-builtin-import -- fixture loader reads JSON from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  COMPUTE_PROTOCOL_VERSION,
  ComputeRequestId,
  ComputeSessionGeneration,
  ComputeSessionId,
  decodeComputeProtocolMessage,
  makeComputeFrameDecoder,
} from "@scientfactory/compute";

import {
  SERVER_TO_BRIDGE_TYPES,
  decodeBridgeMessage,
  makeBridgeSequenceTracker,
  validateBridgeSequence,
  ExecutePayload,
  DisplayPayload,
  KernelPortsPayload,
  type BridgeMessage,
} from "./BridgeProtocol.ts";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

const sessionId = ComputeSessionId.make("session-test");
const generation = ComputeSessionGeneration.make(1);

const envelope = (
  type: string,
  payload: unknown,
  overrides?: Partial<{
    readonly requestId: ComputeRequestId | null;
    readonly sequence: number;
  }>,
) => ({
  protocolVersion: COMPUTE_PROTOCOL_VERSION,
  type,
  sessionId,
  generation,
  requestId: overrides?.requestId ?? null,
  sequence: overrides?.sequence ?? 0,
  payload,
});

const loadFixture = (name: string): string =>
  NodeFS.readFileSync(NodePath.join(here, "fixtures", "bridge", name), "utf-8");

// Compiled once: `decodeUnknownSync` rebuilds the decoder on every call.
const decodeKernelPorts = Schema.decodeUnknownSync(KernelPortsPayload);
const decodeExecute = Schema.decodeUnknownSync(ExecutePayload);
const decodeDisplay = Schema.decodeUnknownSync(DisplayPayload);

describe("bridge protocol payload schemas", () => {
  it("rejects external or invalid kernel endpoint assignments", () => {
    expect(() =>
      decodeKernelPorts({
        ip: "0.0.0.0",
        shell: 41_001,
        iopub: 41_002,
        stdin: 41_003,
        heartbeat: 41_004,
        control: 41_005,
      }),
    ).toThrow();
    expect(() =>
      decodeKernelPorts({
        ip: "127.0.0.1",
        shell: 0,
        iopub: 41_002,
        stdin: 41_003,
        heartbeat: 41_004,
        control: 41_005,
      }),
    ).toThrow();
  });

  it("applies execute bounds to UTF-8 bytes, not only characters", () => {
    expect(() =>
      decodeExecute({
        code: "é".repeat(600_000),
        silent: false,
        storeHistory: true,
      }),
    ).toThrow();
  });

  // regression: eed0733208 feat(compute): implement Phase 4 scientific workflow
  it("bounds SVG display payloads by UTF-8 bytes", () => {
    expect(() =>
      decodeDisplay({
        mediaType: "image/svg+xml",
        data: `<svg>${"é".repeat(4 * 1024 * 1024 + 1)}</svg>`,
      }),
    ).toThrow();
  });
});

describe("bridge protocol message decoding", () => {
  it.effect("rejects a wrong-direction message", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decodeBridgeMessage(
          envelope("hello", {
            buildId: "build-1",
            frameLimit: 16 * 1024 * 1024,
            requiredCapabilities: ["execute"],
            ownerToken: "token-abc",
          }),
          "bridge-to-server",
        ),
      );
      expect(error.message).toContain("server-to-bridge");
    }),
  );

  it.effect("rejects a command-correlated message with null requestId", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decodeBridgeMessage(
          envelope(
            "execute",
            { code: "print(1)", silent: false, storeHistory: true },
            { requestId: null },
          ),
        ),
      );
      expect(error.message).toContain("non-null requestId");
    }),
  );
});

describe("bridge protocol sequence tracking", () => {
  const msg = (
    type: string,
    sequence: number,
    payload: unknown,
    reqId: ComputeRequestId | null = null,
  ): BridgeMessage => ({
    type: type as any,
    sessionId,
    generation,
    requestId: reqId,
    sequence,
    direction: SERVER_TO_BRIDGE_TYPES.has(type as any) ? "server-to-bridge" : "bridge-to-server",
    payload,
  });

  it.effect("rejects a gap in sequence", () =>
    Effect.gen(function* () {
      const tracker = makeBridgeSequenceTracker("bridge-to-server");
      yield* validateBridgeSequence(tracker, msg("hello-ack", 0, {}));
      const error = yield* Effect.flip(validateBridgeSequence(tracker, msg("kernel-ready", 2, {})));
      expect(error.message).toContain("Expected sequence 1");
    }),
  );
});

describe("bridge protocol golden fixtures", () => {
  const decodeFromWire = (json: string) =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      const frameBytes = encoder.encode(json);
      const framed = new Uint8Array(4 + frameBytes.byteLength);
      new DataView(framed.buffer).setUint32(0, frameBytes.byteLength, false);
      framed.set(frameBytes, 4);
      const [decoded] = yield* makeComputeFrameDecoder().push(framed);
      const message = yield* decodeComputeProtocolMessage(decoded!);
      return yield* decodeBridgeMessage(message);
    });

  it.effect("decodes the hello-ack golden fixture", () =>
    Effect.gen(function* () {
      const message = yield* decodeFromWire(loadFixture("hello-ack.json"));
      expect(message.type).toBe("hello-ack");
      expect(message.direction).toBe("bridge-to-server");
    }),
  );

  it.effect("decodes the stream golden fixture", () =>
    Effect.gen(function* () {
      const message = yield* decodeFromWire(loadFixture("stream.json"));
      expect(message.type).toBe("stream");
    }),
  );

  it.effect("decodes the error golden fixture", () =>
    Effect.gen(function* () {
      const message = yield* decodeFromWire(loadFixture("error.json"));
      expect(message.type).toBe("error");
    }),
  );

  it.effect("decodes the execution-complete golden fixture", () =>
    Effect.gen(function* () {
      const message = yield* decodeFromWire(loadFixture("execution-complete.json"));
      expect(message.type).toBe("execution-complete");
    }),
  );

  it.effect("decodes the interrupt-result golden fixture", () =>
    Effect.gen(function* () {
      const message = yield* decodeFromWire(loadFixture("interrupt-result.json"));
      expect(message.type).toBe("interrupt-result");
    }),
  );
});
