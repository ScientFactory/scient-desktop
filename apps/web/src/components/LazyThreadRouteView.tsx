import { lazyPanel } from "../lib/lazyPanel";
import { ChatLoadingState } from "./ChatLoadingState";

// The layout owns this instance across draft promotion and thread switches.
export const LazyThreadRouteView = lazyPanel(
  async () => ({ default: (await import("./ThreadRouteView")).ThreadRouteView }),
  <ChatLoadingState />,
);

// The router starts the layout and child loaders in parallel. A direct open
// needs both chunks on its first render. Hover and home only warm the panel.
export function loadThreadRouteView({ preload }: { preload: boolean }) {
  return preload ? LazyThreadRouteView.preload() : LazyThreadRouteView.ensureLoaded();
}
