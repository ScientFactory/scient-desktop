import * as NodeModule from "node:module";

let attempted = false;

/**
 * PDF.js loads `@napi-rs/canvas` in every PDF validation worker. On Windows, ending the only
 * worker that uses it unloads the module under its own threads and the server exits
 * (0xC0000005); a reference held here keeps it loaded. Only the binding: the entry scans fonts.
 * Returns why it could not be loaded, on the first call only.
 */
export function pinNativeCanvas(): unknown {
  if (attempted) return undefined;
  attempted = true;
  try {
    NodeModule.createRequire(import.meta.url)("@napi-rs/canvas/js-binding.js");
    return undefined;
  } catch (cause) {
    return cause ?? new Error("The native canvas module could not be loaded.");
  }
}
