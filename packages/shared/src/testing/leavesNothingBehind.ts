// Setup for tests whose files share one process (see .github/scripts/shared-test-files.mjs):
// a file that changes the environment, the console or a global would change the files after it.
import { aroundAll, expect } from "vite-plus/test";

// What a library adds to the global object once per process, for its own use. Only adding it is
// accepted: a file that replaces or removes one still fails.
const ADDED_BY_LIBRARIES = new Set([
  "globalThis.__BUILD_DISABLE_RHC__",
  "globalThis.__TSR_CACHE__",
  "globalThis.__clerkSharedModules",
  "globalThis.__generaltranslation",
  "globalThis.Symbol(@cursor/sdk/inFlightLocalRuns)",
  "globalThis.Symbol(signal-exit emitter)",
  "globalThis.Symbol(ͼ)",
]);
// Effect points this at the fiber that is running.
const CHANGES_ALL_THE_TIME = "globalThis.~effect/Fiber/currentFiber";

function readState() {
  const state = new Map<string, ReadonlyArray<unknown>>([
    ["process.env", [process.env]],
    ["process.cwd()", [process.cwd()]],
    ["process.cwd", [process.cwd]],
    ["process.chdir", [process.chdir]],
  ]);
  const watched: ReadonlyArray<readonly [string, object]> = [
    ["globalThis", globalThis],
    ["console", console],
    ["process.env", process.env],
    ["Math", Math],
    ["Date", Date],
    ["Object.prototype", Object.prototype],
    ["Array.prototype", Array.prototype],
    ["String.prototype", String.prototype],
    ["Promise.prototype", Promise.prototype],
  ];
  for (const [name, target] of watched)
    for (const key of Reflect.ownKeys(target)) {
      const found = Object.getOwnPropertyDescriptor(target, key);
      if (found)
        state.set(`${name}.${String(key)}`, [
          found.value,
          found.get,
          found.set,
          found.writable,
          found.enumerable,
          found.configurable,
        ]);
    }
  state.delete(CHANGES_ALL_THE_TIME);
  return state;
}

// Looking at some of Node's globals loads them, which adds others. Load them before comparing.
readState();
const before = readState();

// Around the file rather than after it: `afterAll` runs before the cleanup `beforeAll` returns.
aroundAll(async (runFile) => {
  await runFile();
  const after = readState();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((name) => {
    const was = before.get(name);
    const is = after.get(name);
    if (was === undefined && ADDED_BY_LIBRARIES.has(name)) return false;
    return !was || !is || was.some((part, index) => !Object.is(part, is[index]));
  });
  expect(
    changed,
    "This file shares a process with others and left these changed. Undo the change, or give the " +
      "file its own process: NEEDS_OWN_PROCESS in .github/scripts/shared-test-files.mjs.",
  ).toEqual([]);
});
