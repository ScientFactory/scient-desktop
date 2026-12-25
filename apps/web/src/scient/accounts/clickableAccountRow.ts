import type { ComponentPropsWithoutRef } from "react";

const CLICKABLE = "cursor-pointer hover:bg-accent/40";
/** A clickable row whose control stays beside its title at any width (`accounts.css`). */
export const INLINE_ROW = `accounts-inline ${CLICKABLE}`;

export function clickableAccountRow(open: () => void): ComponentPropsWithoutRef<"div"> {
  const owns = (event: { target: EventTarget; currentTarget: HTMLElement }) =>
    event.target instanceof Element &&
    event.currentTarget.contains(event.target) &&
    !event.target.closest(
      'button, a, input, select, [role="menuitem"], [data-slot="menu-trigger"]',
    );
  return {
    role: "button",
    tabIndex: 0,
    className: CLICKABLE,
    onClick: (event) => {
      if (owns(event)) open();
    },
    onKeyDown: (event) => {
      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        open();
      }
    },
  };
}
