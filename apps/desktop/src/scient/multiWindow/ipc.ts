import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { updatePreviewSurface } from "./nativePreview.ts";
import { locateDrop, receivesReveal, setWindowThread } from "./targets.ts";
import {
  WINDOW_THREAD_CHANNEL,
  LOCATE_TAB_DROP_CHANNEL,
  OPEN_NEW_WINDOW_CHANNEL,
  PREVIEW_SURFACE_CHANNEL,
} from "../../ipc/channels.ts";
import { makeIpcMethod } from "../../ipc/DesktopIpc.ts";
import { DesktopWindow } from "../../window/DesktopWindow.ts";
import { appWindowForSender } from "./appWindows.ts";

export const openNewWindow = makeIpcMethod({
  channel: OPEN_NEW_WINDOW_CHANNEL,
  payload: Schema.UndefinedOr(
    Schema.Struct({
      route: Schema.optional(Schema.String),
      atCursor: Schema.optional(Schema.Boolean),
      dropPoint: Schema.optional(Schema.Struct({ x: Schema.Int, y: Schema.Int })),
    }),
  ),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.window.openNewWindow")(function* (input, event) {
    // Guest webviews and other windows cannot open app windows.
    if (Option.isNone(yield* appWindowForSender(yield* ElectronWindow, event?.sender.id))) {
      return false;
    }
    const desktopWindow = yield* DesktopWindow;
    return yield* desktopWindow.openNewWindow(input?.route, {
      atCursor: input?.atCursor,
      dropPoint: input?.dropPoint,
    });
  }),
});

const number = Schema.Finite;
export const previewSurface = makeIpcMethod({
  channel: PREVIEW_SURFACE_CHANNEL,
  payload: Schema.Struct({
    tabId: Schema.String,
    lease: Schema.String,
    action: Schema.Literals(["mount", "release", "focus", "layout", "cover"]),
    partition: Schema.optional(Schema.String),
    src: Schema.optional(Schema.String),
    layout: Schema.optional(
      Schema.Struct({
        x: number,
        y: number,
        width: number,
        height: number,
        left: number,
        top: number,
        pageWidth: number,
        pageHeight: number,
        scale: number,
        visible: Schema.Boolean,
        selected: Schema.optional(Schema.Boolean),
        drawing: Schema.Boolean,
        agentLabel: Schema.optional(Schema.String),
        pointer: Schema.optional(
          Schema.Struct({ x: number, y: number, opacity: number, click: number }),
        ),
      }),
    ),
  }),
  result: Schema.Union([Schema.Number, Schema.String]),
  handler: Effect.fn("desktop.ipc.preview.surface")(function* (request, event) {
    const owner = yield* appWindowForSender(yield* ElectronWindow, event?.sender.id);
    if (Option.isNone(owner)) return 0;
    return yield* Effect.promise(() => updatePreviewSurface(owner.value, request).catch(() => 0));
  }),
});

export const windowThread = makeIpcMethod({
  channel: WINDOW_THREAD_CHANNEL,
  payload: Schema.Struct({
    key: Schema.NullOr(Schema.String),
    request: Schema.optional(Schema.String),
  }),
  result: Schema.Number,
  handler: Effect.fn("desktop.ipc.window.thread")(function* ({ key, request }, event) {
    const registry = yield* ElectronWindow;
    const owner = yield* appWindowForSender(registry, event?.sender.id);
    if (Option.isNone(owner)) return 0;
    if (request !== undefined && key !== null) {
      return receivesReveal(yield* registry.appWindows, owner.value, key, request)
        ? owner.value.id
        : 0;
    }
    setWindowThread(owner.value, key);
    return owner.value.id;
  }),
});

export const locateTabDrop = makeIpcMethod({
  channel: LOCATE_TAB_DROP_CHANNEL,
  payload: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
  result: Schema.NullOr(
    Schema.Struct({
      screen: Schema.Struct({ x: Schema.Int, y: Schema.Int }),
      target: Schema.NullOr(Schema.Struct({ id: Schema.Int, x: Schema.Finite, y: Schema.Finite })),
    }),
  ),
  handler: Effect.fn("desktop.ipc.window.drop")(function* (point, event) {
    const registry = yield* ElectronWindow;
    const owner = yield* appWindowForSender(registry, event?.sender.id);
    if (Option.isNone(owner)) return null;
    return locateDrop(yield* registry.appWindows, owner.value, point);
  }),
});
