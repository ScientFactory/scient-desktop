import { expect, it } from "vite-plus/test";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { inkClipboardPort } from "./scientTeX/inkClipboardPort";

it("retains only the last private copy in the Visual worker and checks its visible text", async () => {
  const port = inkClipboardPort()!;
  const token = "local-" + Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  const first = new BroadcastChannel("scientex-clipboard-" + token);
  const second = new BroadcastChannel("scientex-clipboard-" + token + "-next");
  function request(channel: BroadcastChannel, key: string, plain: string) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped.
    channel.postMessage({ request: key, plain });
  }
  const seen = new Map<string, string>();
  first.onmessage = second.onmessage = (e) => seen.set(e.data.response, e.data.source);
  try {
    port.postMessage({ token, plain: "A", source: "first" });
    // A newly launched worker may still be loading its module.
    await expect
      .poll(() => {
        request(first, "first", "A");
        return seen.get("first");
      })
      .toBe("first");
    port.postMessage({ token: token + "-next", plain: "B", source: "second" });
    await expect
      .poll(() => {
        request(second, "second", "B");
        return seen.get("second");
      })
      .toBe("second");
    request(first, "expired", "A");
    request(second, "mismatch", "other");
    request(second, "valid", "B");
    await expect.poll(() => seen.get("valid")).toBe("second");
    expect(seen.has("mismatch")).toBe(false);
    expect(seen.has("expired")).toBe(false);
  } finally {
    port.postMessage(null);
    first.close();
    second.close();
  }
});

it("does not replace the clipboard on a refused read-only cut", () => {
  const session = createScientexSession("Text");
  const host = document.createElement("div");
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    readOnly: true,
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
  });
  try {
    view.focus();
    const input = host.querySelector("textarea")!;
    input.setSelectionRange(0, 4);
    const data = new DataTransfer();
    const cut = new ClipboardEvent("cut", { clipboardData: data, cancelable: true });
    input.dispatchEvent(cut);
    expect(cut.defaultPrevented).toBe(true);
    expect(data.types).toHaveLength(0);
    expect(session.source()).toBe("Text");
  } finally {
    view.unmount();
    host.remove();
  }
});
