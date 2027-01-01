import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
export const LocalArtworkContext = createContext<{ target: Element; outlet: HTMLElement } | null>(
  null,
);

// Only the selected artwork may mount its existing explicit consent controls.
export function ArtworkTools({
  root,
  children,
}: {
  root: { current: HTMLElement | null };
  children: ReactNode;
}) {
  const panel = useContext(LocalArtworkContext);
  return panel && root.current && panel.target.contains(root.current)
    ? createPortal(children, panel.outlet)
    : null;
}
