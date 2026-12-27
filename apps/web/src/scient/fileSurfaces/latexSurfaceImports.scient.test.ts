import { expect, it, vi } from "vite-plus/test";
import { warmableLatexImport } from "./latexSurfaceImports";

it.each([true, false])("allows demand to retry a failed preload, joined %s", async (joined) => {
  const gate = Promise.withResolvers<string>();
  const load = vi.fn(async () => "retry").mockImplementationOnce(() => gate.promise);
  const chunk = warmableLatexImport(load);
  chunk.preload();
  chunk.preload();
  const inFlight = joined ? chunk.open() : undefined;
  expect(load).toHaveBeenCalledOnce();
  gate.reject(new Error("offline"));
  await gate.promise.catch(() => {});
  expect(await (inFlight ?? chunk.open())).toBe("retry");
  chunk.preload();
  expect(await chunk.open()).toBe("retry");
  expect(load).toHaveBeenCalledTimes(2);
});

it("does not retry failed speculation on its own or repeatedly retry demand", async () => {
  const load = vi.fn(async () => {
    throw new Error("offline");
  });
  const chunk = warmableLatexImport(load);
  chunk.preload();
  await Promise.resolve();
  await Promise.resolve();
  expect(load).toHaveBeenCalledOnce();
  await expect(chunk.open()).rejects.toThrow("offline");
  expect(load).toHaveBeenCalledTimes(2);
});
