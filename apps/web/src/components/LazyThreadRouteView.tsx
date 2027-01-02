import { lazyPanel } from "../lib/lazyPanel";
import { ChatLoadingState } from "./ChatLoadingState";

// Child loaders start after the router requests the layout chunk. Warm the same
// panel the layout renders, without waiting for either download to finish first.
export const LazyThreadRouteView = lazyPanel(
  async () => ({ default: (await import("./ThreadRouteView")).ThreadRouteView }),
  <ChatLoadingState />,
);
