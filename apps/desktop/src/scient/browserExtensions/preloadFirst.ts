// Runs before the library's own script in an extension's page or worker. That script ends by
// freezing `chrome`, which Chrome leaves open: extensions that add to it, or wrap it, then fail as
// they start. `Object.freeze` passes `chrome` by until `browser-extension-preload.ts` puts it back,
// and keeps each API in its place another way.
import { contextBridge } from "electron";

if (process.type === "service-worker" || location.href.startsWith("chrome-extension://"))
  contextBridge.executeInMainWorld({
    func: () => {
      const page = globalThis as unknown as { chrome?: unknown };
      const freeze = Object.freeze;
      Object.defineProperty(page, "scientFreeze", { value: freeze, configurable: true });
      Object.freeze = ((value: unknown) =>
        value === page.chrome ? value : freeze(value)) as typeof Object.freeze;
    },
  });
