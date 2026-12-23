// Setup for tests whose files share one process (see .github/scripts/shared-test-files.mjs):
// a file that changes the environment, the console or a global would change the files after it.
import { afterAll, expect } from "vite-plus/test";

// Markers that libraries keep on the global object, once per process, for their own use.
const LIBRARY_MARKER =
  /^globalThis\.(?:__|~effect\/|Symbol\((?:undici\.|signal-exit |@cursor\/sdk\/|ͼ\)))/u;

const WATCHED: ReadonlyArray<readonly [string, object]> = [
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

function readState() {
  const state = new Map<string, unknown>([
    ["process.cwd()", process.cwd()],
    ["process.cwd", process.cwd],
    ["process.chdir", process.chdir],
  ]);
  for (const [name, target] of WATCHED)
    for (const key of Reflect.ownKeys(target)) {
      const property = Object.getOwnPropertyDescriptor(target, key);
      if (property) state.set(`${name}.${String(key)}`, property.get ?? property.value);
    }
  return state;
}

const before = readState();

// Registered before the file's own hooks, so it runs after them.
afterAll(() => {
  const after = readState();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (name) =>
      !LIBRARY_MARKER.test(name) &&
      (before.has(name) !== after.has(name) || !Object.is(before.get(name), after.get(name))),
  );
  expect(
    changed,
    "This file shares a process with others and left these changed. Undo the change, or give the " +
      "file its own process: NEEDS_OWN_PROCESS in .github/scripts/shared-test-files.mjs.",
  ).toEqual([]);
});
