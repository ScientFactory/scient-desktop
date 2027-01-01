import { expect, it, vi } from "vite-plus/test";
import { warmableLatexImport } from "./latexSurfaceImports";

it.each([
  { name: "a joined preload", joined: true, recovers: true },
  { name: "an earlier preload", joined: false, recovers: true },
  { name: "a preload that fails again", joined: false, recovers: false },
])("retries $name only when Visual is opened", async ({ joined, recovers }) => {
  const gate = Promise.withResolvers<string>();
  const load = vi
    .fn(async () => {
      if (!recovers) throw new Error("offline");
      return "retry";
    })
    .mockImplementationOnce(() => gate.promise);
  const chunk = warmableLatexImport(load);
  chunk.preload();
  chunk.preload();
  const inFlight = joined ? chunk.open() : undefined;
  gate.reject(new Error("offline"));
  if (!joined) {
    await gate.promise.catch(() => {});
    await Promise.resolve();
  }
  expect(load).toHaveBeenCalledOnce();
  const opened = inFlight ?? chunk.open();
  if (recovers) {
    expect(await opened).toBe("retry");
    chunk.preload();
    expect(await chunk.open()).toBe("retry");
  } else await expect(opened).rejects.toThrow("offline");
  expect(load).toHaveBeenCalledTimes(2);
});
