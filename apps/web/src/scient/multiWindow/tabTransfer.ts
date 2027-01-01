import { randomUUID } from "../../lib/utils";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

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
import {
  consumePreviewTakeover,
  recoverPreviewHost,
  takeOverPreviewTabWhenShown,
} from "./previewHostOwnership";

type Point = { x: number; y: number };
type Offer = {
  ref: ScopedThreadRef;
  surface: RightPanelSurface;
  route: string;
  session?: PreviewSessionSnapshot | undefined;
  needsGuest: boolean;
};
type Message = { ticket: string } & (
  | { type: "probe"; point: Point; windowId: number }
  | { type: "ready"; target: string; index: number | null }
  | { type: "offer"; target: string; index: number | null; offer: Offer; expires: number }
  | { type: "accepted"; target: string }
  | { type: "abort" | "committed"; target: string }
);
const pending = new Map<
  string,
  { offer: Offer; target?: string; opening: boolean; expires: number }
>();
const incoming = new Map<string, () => void>();
function expire(ticket: string) {
  const task = pending.get(ticket);
  pending.delete(ticket);
  if (!task?.target) return;
  send({ ticket, type: "abort", target: task.target });
  const { ref, surface } = task.offer;
  if (
    surface.kind === "preview" &&
    surface.resourceId &&
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId ===
      surface.id
  ) {
    recoverPreviewHost(surface.resourceId);
  }
}
let channel: BroadcastChannel | undefined;
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin and is origin-scoped.
const send = (message: Message) => channel?.postMessage(message);

function stripAt(point: Point) {
  if (document.visibilityState === "hidden") return null;
  const strip = document.querySelector<HTMLElement>("[data-right-panel-tabbar][data-panel-thread]");
  if (!strip) return null;
  const { x, y } = point;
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
    const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    const previous = panel();
    if (surface.kind === "preview" && surface.resourceId) {
      if (session) applyPreviewServerSnapshot(ref, session);
      takeOverPreviewTabWhenShown(surface.resourceId);
      setActivePreviewTab(ref, surface.resourceId);
    }
    useRightPanelStore.getState().transferIn(ref, surface, index);
    const received = panel();
    // Undo only the provisional insertion. Never overwrite edits, a replacement
    // with the same id, or a tab that the receiver already owned.
    const rollback = () => {
      incoming.delete(ticket);
      if (surface.kind === "preview" && surface.resourceId)
        consumePreviewTakeover(surface.resourceId);
      if (panel() === received) useRightPanelStore.getState().restoreThreadState(ref, previous);
      else if (!previous.surfaces.some((s) => s.id === surface.id)) {
        const inserted = received.surfaces.find((s) => s.id === surface.id);
        if (inserted) useRightPanelStore.getState().transferOut(ref, inserted);
      }
    };
    incoming.set(ticket, rollback);
    const confirm = () => {
      if (!incoming.has(ticket)) return;
      if (Date.now() >= expires) return rollback();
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
        // If the source itself closed, keep the successfully registered page.
        window.setTimeout(() => incoming.delete(ticket), Math.max(0, expires - Date.now()) + 5000);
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
  const windowId = window.desktopBridge.setWindowThread?.(null).catch(() => 0);
  channel = new BroadcastChannel("scient-panel-move-v1");
  channel.onmessage = ({ data: msg }: MessageEvent<Message>) => {
    if (msg.type === "probe") {
      const index = stripAt(msg.point);
      if (index !== null)
        void windowId?.then((own) => {
          if (msg.windowId === own) send({ type: "ready", target: id, ticket: msg.ticket, index });
        });
      return;
    }
    if (msg.type === "offer") {
      if (msg.target === id) receive(router, msg);
      return;
    }
    if (msg.type === "abort" || msg.type === "committed") {
      if (msg.target === id) {
        if (msg.type === "abort") incoming.get(msg.ticket)?.();
        incoming.delete(msg.ticket);
      }
      return;
    }
    const task = pending.get(msg.ticket);
    if (!task) return;
    if (Date.now() >= task.expires) return expire(msg.ticket);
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
      if (
        !selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          ref,
        ).surfaces.includes(surface)
      )
        return expire(msg.ticket);
      pending.delete(msg.ticket);
      useRightPanelStore.getState().transferOut(ref, surface);
      send({ type: "committed", ticket: msg.ticket, target: msg.target });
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
  window.setTimeout(() => expire(ticket), 20000);
  const open = (screen?: Point) => {
    const task = pending.get(ticket);
    if (!task || task.target) return;
    task.opening = true;
    void window.desktopBridge
      ?.openNewWindow?.(
        `${route}${route.includes("?") ? "&" : "?"}panelMove=${ticket}`,
        screen ? { atCursor: true, dropPoint: screen } : point ? { atCursor: true } : undefined,
      )
      .then((ok) => {
        if (!ok) pending.delete(ticket);
      })
      .catch(() => pending.delete(ticket));
  };
  const locate = window.desktopBridge?.locateTabDrop;
  if (!point || !locate) return open();
  void locate(point)
    .then((result) => {
      if (!result?.target) return open(result?.screen);
      send({ type: "probe", ticket, point: result.target, windowId: result.target.id });
      window.setTimeout(() => open(result.screen), 150);
    })
    .catch(() => open());
}
