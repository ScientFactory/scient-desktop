import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { updatePreviewSurface } from "./nativePreview.ts";
import { OPEN_NEW_WINDOW_CHANNEL, PREVIEW_SURFACE_CHANNEL } from "../../ipc/channels.ts";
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
