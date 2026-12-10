import { spawnMspConnection, type MspHandshake, type SpawnedMspConnection } from "@muse-code/sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createMuseSdkHost } from "./sdk.ts";

vi.mock("@muse-code/sdk", () => ({ spawnMspConnection: vi.fn() }));

function pending<A>() {
  let resolve = (_value: A) => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function mockSpawn() {
  const startup = pending<SpawnedMspConnection>();
  const shutdown = pending<{ code: number; signal: null }>();
  const closing = pending<void>();
  const initialize = vi.fn(() => startup.promise);
  const close = vi.fn(() => {
    closing.resolve();
    return shutdown.promise;
  });
  vi.mocked(spawnMspConnection).mockReturnValue({ initialize, close } as unknown as MspHandshake);
  return { startup, shutdown, closing };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("Muse SDK host (Scient)", () => {
  it("reports shutdown after failed initialization only once native close is confirmed", async () => {
    const fixture = mockSpawn();
    const onClosed = vi.fn();
    const starting = createMuseSdkHost({ binaryPath: "fixture-muse", onClosed });
    const failed = expect(starting).rejects.toThrow("Fixture initialization failed.");
    fixture.startup.reject(new Error("Fixture initialization failed."));
    await fixture.closing.promise;
    expect(onClosed).not.toHaveBeenCalled();
    fixture.shutdown.resolve({ code: 0, signal: null });
    await failed;
    expect(onClosed).toHaveBeenCalledOnce();
  });
});
