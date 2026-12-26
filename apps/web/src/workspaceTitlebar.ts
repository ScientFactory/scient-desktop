// Match the sidebar gap during a drag, before pointer-up commits its visibility.
// A macOS thread pop-out has no sidebar, so its title bar starts after the native window buttons.
// SCIENT-FORK: The sidebar and collapsed icon rail reserve space at the inline start in both directions.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-popout-window-buttons]_&]:ps-[var(--desktop-window-controls-inset,90px)] [[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:ps-[var(--workspace-titlebar-content-start)] [[data-sidebar-drag-state=collapsed]_&]:ps-[var(--workspace-titlebar-content-start)] max-md:[[data-sidebar-state=expanded]_&]:ps-[var(--workspace-titlebar-content-start)] [[data-sidebar-drag-state]_&]:transition-none!";
