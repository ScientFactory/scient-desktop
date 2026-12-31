import { vi } from "vite-plus/test";

/** Simulate a small book for which only the assembled text fits in storage. */
export function refuseProjectFiles(slot: string) {
  const setItem = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === slot && value.includes('"files":'))
      throw new DOMException("full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
}
