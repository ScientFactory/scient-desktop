import { expect, it } from "vite-plus/test";

import { LRUCache } from "./lruCache";

it("drops the old value when its replacement is too large to keep", () => {
  const cache = new LRUCache<string>(10, 25);
  cache.set("icon", "old", 10);
  cache.set("other", "kept", 10);

  cache.set("icon", "oversized", 26);

  expect(cache.get("icon")).toBeNull();
  // The old value's bytes are free again, so this fits without evicting anything.
  cache.set("next", "fits", 15);
  expect(cache.get("other")).toBe("kept");
  expect(cache.get("next")).toBe("fits");
});
