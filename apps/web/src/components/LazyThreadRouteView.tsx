import { lazyPanel } from "../lib/lazyPanel";
import { ChatLoadingState } from "./ChatLoadingState";

// Both the initial route match and the layout use this instance. A completed
// preload lets the layout mount the conversation on its first render.
export const LazyThreadRouteView = lazyPanel(
  async () => ({ default: (await import("./ThreadRouteView")).ThreadRouteView }),
  <ChatLoadingState />,
);
