import type { CDPSession } from "playwright-core";

// Playwright sends keys on a different session. Keep the test clock still until
// BrowserActivity has received both keydown and the following beforeinput.
export async function typeAndObserve(cdp: CDPSession, type: () => Promise<unknown>) {
  const observed = Promise.withResolvers<void>();
  const receive = ({ name, payload }: { name: string; payload: string }) => {
    if (name === "__scientBrowserActivity" && JSON.parse(payload)[0] === "typing") {
      observed.resolve();
    }
  };
  cdp.on("Runtime.bindingCalled", receive);
  try {
    await type();
    await observed.promise;
  } finally {
    cdp.off("Runtime.bindingCalled", receive);
  }
}
