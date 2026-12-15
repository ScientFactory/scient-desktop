import { randomUUID } from "../../lib/utils";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";

import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  setActivePreviewTab,
} from "../../previewStateStore";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import type { AppRouter } from "../../router";
import { requestActiveSurfaceDeparture } from "../fileSurfaces/activeSurfaceDeparture";
import { takeOverPreviewTabWhenShown } from "./previewHostOwnership";

type Point = { x: number; y: number };
type Offer = {
  ref: ScopedThreadRef;
  surface: RightPanelSurface;
  route: string;
  session?: PreviewSessionSnapshot | undefined;
  needsGuest: boolean;
};
type Message = { ticket: string } & (
  | { type: "probe"; point: Point }
  | { type: "ready"; target: string; index: number | null }
  | { type: "offer"; target: string; index: number | null; offer: Offer; expires: number }
  | { type: "accepted"; target: string }
);
const pending = new Map<
  string,
  { offer: Offer; target?: string; opening: boolean; expires: number }
>();
let channel: BroadcastChannel | undefined;
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin and is origin-scoped.
const send = (message: Message) => channel?.postMessage(message);

function stripAt(point: Point) {
  if (document.visibilityState === "hidden") return null;
  const strip = document.querySelector<HTMLElement>("[data-right-panel-tabbar][data-panel-thread]");
  if (!strip) return null;
  const scale = window.outerWidth / window.innerWidth || 1;
  const x = (point.x - window.screenX) / scale;
  const y = (point.y - window.screenY - (window.outerHeight - window.innerHeight * scale)) / scale;
  const rect = strip.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top - 8 || y > rect.bottom + 8) return null;
  const tabs = Array.from(strip.querySelectorAll("[data-panel-surface]"));
  const rtl = getComputedStyle(strip).direction === "rtl";
  const index = tabs.findIndex((tab) => {
    const box = tab.getBoundingClientRect();
    return rtl ? x > box.left + box.width / 2 : x < box.left + box.width / 2;
  });
  return index < 0 ? tabs.length : index;
}

function receive(router: AppRouter, message: Extract<Message, { type: "offer" }>) {
  const {
    offer: { ref, surface, session, route, needsGuest },
    ticket,
    index,
    target,
    expires,
  } = message;
  const key = scopedThreadKey(ref);
  const stripSelector = `[data-panel-thread="${CSS.escape(key)}"]`;
  const activate = () => {
    if (Date.now() >= expires) return;
    if (surface.kind === "preview" && surface.resourceId) {
      if (session) applyPreviewServerSnapshot(ref, session);
      takeOverPreviewTabWhenShown(surface.resourceId);
      setActivePreviewTab(ref, surface.resourceId);
    }
    useRightPanelStore.getState().transferIn(ref, surface, index);
    const confirm = () => {
      if (Date.now() >= expires) return;
      const active = document.querySelector(
        `${stripSelector} [data-panel-surface="${CSS.escape(surface.id)}"][data-active-tab=true]`,
      );
      const guest =
        surface.kind !== "preview" ||
        !surface.resourceId ||
        !needsGuest ||
        document.querySelector(
          `[data-preview-server-tab="${CSS.escape(surface.resourceId)}"][data-preview-ready]`,
        );
      if (active && guest) {
        send({ type: "accepted", ticket, target });
        window.focus();
      } else window.setTimeout(confirm, 50);
    };
    confirm();
  };
  if (index !== null && !document.querySelector(stripSelector)) {
    // Navigate through the normal blockers when the receiving window shows another thread.
    router.history.push(route);
    const arrived = () => {
      if (Date.now() >= expires) return;
      if (window.location.hash.slice(1).split("?")[0] === route.split("?")[0]) activate();
      else window.setTimeout(arrived, 50);
    };
    window.setTimeout(arrived, 0);
  } else requestActiveSurfaceDeparture(ref, surface.id, activate);
}

/** Only an opaque one-use ticket crosses the URL. The sender retains the resource until receipt. */
export function startTabTransfers(router: AppRouter, ticket: string | undefined) {
  if (window.desktopBridge?.additionalAppWindow === undefined) return;
  const id = randomUUID();
  channel = new BroadcastChannel("scient-panel-move-v1");
  channel.onmessage = ({ data: msg }: MessageEvent<Message>) => {
    if (msg.type === "probe") {
      const index = stripAt(msg.point);
      if (index !== null) send({ type: "ready", target: id, ticket: msg.ticket, index });
      return;
    }
    if (msg.type === "offer") {
      if (msg.target === id) receive(router, msg);
      return;
    }
    const task = pending.get(msg.ticket);
    if (!task || Date.now() >= task.expires) return;
    const { offer, expires } = task;
    const { ref, surface } = offer;
    if (msg.type === "ready" && !task.target && task.opening === (msg.index === null)) {
      if (
        !selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          ref,
        ).surfaces.includes(surface)
      )
        return;
      task.target = msg.target;
      send({ ...msg, type: "offer", offer, expires });
    } else if (msg.type === "accepted" && msg.target === task.target) {
      pending.delete(msg.ticket);
      useRightPanelStore.getState().transferOut(ref, surface);
    }
  };
  if (ticket) send({ type: "ready", target: id, ticket, index: null });
}

export function movePanelTab(ref: ScopedThreadRef, surfaceId: string, point?: Point) {
  const surface = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    ref,
  ).surfaces.find((s) => s.id === surfaceId);
  if (!surface || !channel || [...pending.values()].some((item) => item.offer.surface === surface))
    return;
  const ticket = randomUUID();
  const route = window.location.hash.slice(1) || "/";
  const session =
    surface.kind === "preview" && surface.resourceId
      ? readThreadPreviewState(ref).sessions[surface.resourceId]
      : undefined;
  pending.set(ticket, {
    opening: false,
    expires: Date.now() + 20000,
    offer: {
      ref,
      surface,
      route,
      session,
      needsGuest:
        surface.kind === "preview" &&
        !!surface.resourceId &&
        !!document.querySelector(
          `[data-preview-server-tab="${CSS.escape(surface.resourceId)}"][data-preview-ready]`,
        ),
    },
  });
  window.setTimeout(() => pending.delete(ticket), 20000);
  const open = () => {
    const task = pending.get(ticket);
    if (!task || task.target) return;
    task.opening = true;
    void window.desktopBridge
      ?.openNewWindow?.(
        `${route}${route.includes("?") ? "&" : "?"}panelMove=${ticket}`,
        point ? { atCursor: true, dropPoint: point } : undefined,
      )
      .then((ok) => {
        if (!ok) pending.delete(ticket);
      })
      .catch(() => pending.delete(ticket));
  };
  const insideSource =
    point &&
    point.x >= window.screenX &&
    point.x < window.screenX + window.outerWidth &&
    point.y >= window.screenY &&
    point.y < window.screenY + window.outerHeight;
  if (point && !insideSource) {
    send({ type: "probe", ticket, point });
    window.setTimeout(open, 100);
  } else open();
}
