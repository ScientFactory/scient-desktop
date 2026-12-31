/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */
import { translatableError } from "@t3tools/client-runtime/errors";
import { useMessages, msg, T, useGT, plural, part } from "gt-react";
import { useEffectEvent, useEffect, useRef, useState } from "react";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import type { PaintPage } from "./OfficePages";
// SCIENT-FORK:START
import { use, lazy, Suspense } from "react";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import type { TextLayout } from "~/scient/office/powerpoint/textLayout";
import { EditPresentationButton } from "~/scient/office/powerpoint/EditPresentationButton";
import { officeReaderPlaceKey } from "~/scient/office/officeReaderPlace";
import { OfficeFileContext } from "~/scient/office/officeQuote";
import { ScientOfficeReader, type OfficeReaderDocument } from "~/scient/office/ScientOfficeReader";
import { SlideTextLayer } from "~/scient/office/SlideTextLayer";
import {
  sessionState,
  slotSession,
  type OfficeSession,
  type OfficeSessionSlot,
} from "~/scient/office/officeSession";
// SCIENT-FORK:END
import { createWorkerClient } from "./worker-rpc";
import type { SlideMethods, SlideSummary } from "./slide-protocol";
import { rasterize } from "./vector-pictures";

// SCIENT-FORK: the reader's sidebar, find and text layer.
export type Opened = {
  slides: readonly SlideSummary[];
  paint: PaintPage;
  reader: Pick<OfficeReaderDocument, "thumbnail" | "find">;
  editLayout: (index: number, signal: AbortSignal) => Promise<ReadonlyMap<number, TextLayout>>;
  text: Parameters<typeof SlideTextLayer>[0]["text"];
};
// SCIENT-FORK:START — the opened presentation lives in a session, kept with its file for a reader
// who comes back (scient/office/officeDocuments.ts); the viewer shows whatever state it has reached.
type SlideState = { opened?: Opened; failed: Record<number, boolean>; error?: unknown };

const PowerPointEditor = lazy(() => import("~/scient/office/powerpoint/PowerPointEditor"));
export function openPresentationSession(
  source: ArrayBuffer,
  edit = false,
): OfficeSession<SlideState> {
  const store = sessionState<SlideState>({ failed: {} });
  const controller = new AbortController();
  const worker = new Worker(new URL("./presentation.worker.ts", import.meta.url), {
    type: "module",
  });
  const engine = createWorkerClient<SlideMethods>(worker);
  const fail = (cause: unknown) => {
    if (!controller.signal.aborted) store.set({ ...store.get(), error: cause });
  };
  worker.addEventListener("error", fail);
  worker.addEventListener("messageerror", fail);
  const paint = async (
    index: number,
    canvas: HTMLCanvasElement,
    scale: number,
    pixelRatio: number,
    signal: AbortSignal,
    again = false,
    // A thumbnail's paint must not withdraw the slide's own.
    kind = "slide",
  ): Promise<void> => {
    const result = await engine.call(
      "paint",
      { index, density: pixelRatio * scale },
      { key: `${kind}:${index}`, signal },
    );
    if (signal.aborted || result.kind === "cancelled") {
      if (result.kind === "painted") result.bitmap.close();
      return;
    }
    const failed = result.kind === "failed";
    if (Boolean(store.get().failed[index]) !== failed)
      store.set({ ...store.get(), failed: { ...store.get().failed, [index]: failed } });
    // SCIENT-FORK: an editor cannot put hit targets over a previous frame.
    if (result.kind === "failed" && edit && kind === "slide") throw new Error("Slide paint failed");
    if (result.kind === "failed") return;
    const context = canvas.getContext("bitmaprenderer");
    if (!context) {
      result.bitmap.close();
      throw translatableError(msg("This browser cannot draw slides."));
    }
    canvas.width = result.bitmap.width;
    canvas.height = result.bitmap.height;
    context.transferFromImageBitmap(result.bitmap);
    if (again || !result.vectors.length) return;
    const bitmaps = await Promise.all(result.vectors.map(rasterize));
    if (signal.aborted) {
      bitmaps.forEach((value) => value.bitmap?.close());
      return;
    }
    await engine.call("vectors", bitmaps, {
      transfer: bitmaps.flatMap((value) => (value.bitmap ? [value.bitmap] : [])),
      signal,
    });
    if (!signal.aborted) await paint(index, canvas, scale, pixelRatio, signal, true, kind);
  };
  const bytes = source.slice(0);
  void engine
    .call("open", { bytes, edit }, { transfer: [bytes], signal: controller.signal })
    .then((slides) => {
      if (slides.length === 0 || slides.length > 500)
        throw translatableError(msg("Preview limited to presentations with 1 to 500 slides."));
      store.set({
        ...store.get(),
        opened: {
          slides,
          paint,
          reader: {
            thumbnail: (index, canvas, scale, pixelRatio, signal) =>
              paint(index, canvas, scale, pixelRatio, signal, false, "thumbnail"),
            find: (query, signal) => engine.call("find", { query }, { signal }),
          },
          editLayout: (index, signal) => engine.call("editLayout", { index }, { signal }),
          text: (index, signal) => engine.call("text", { index }, { signal }),
        },
      });
    })
    .catch(fail);
  return {
    state: store.get,
    subscribe: store.subscribe,
    failed: () => store.get().error !== undefined,
    // Measured in the desktop app: about 100 MB for the engine, and 32 times the file for images.
    memory: () => 100 * 1024 * 1024 + source.byteLength * 32,
    close: () => {
      controller.abort();
      engine.close();
    },
  };
}
// SCIENT-FORK:END

export default function Presentation(props: {
  bytes: ArrayBuffer;
  onDetails: (text: string) => void;
  onError: (cause: unknown) => void;
  // SCIENT-FORK: where the opened presentation is kept between visits.
  session?: OfficeSessionSlot | undefined;
  original?: ArrayBuffer | undefined;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const { onError, bytes: source, onDetails, session: slot } = props;
  const gt = useGT();
  // SCIENT-FORK:START
  const file = use(OfficeFileContext);
  const writable = useEnvironmentScope(
    file?.citeThread.environmentId ?? null,
    AuthFilesystemWriteScope,
  );
  const project =
    file && "path" in file && /\.pptx$/i.test(file.path) && !/^([a-z]:|[\\/])/i.test(file.path)
      ? file
      : null;
  const configs = useServerConfigs();
  const editable =
    file !== null &&
    configs.get(file.citeThread.environmentId)?.settings.powerPointEditingEnabled !== false;
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<ArrayBuffer>();
  const [state, setState] = useState<SlideState>({ failed: {} });
  const { opened, failed } = state;
  const scroll = useRef<((index: number, y?: number) => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Shows the presentation session's state, and leaves the session to its slot's owner, or closes it, on unmount.
  useEffect(() => {
    const { session, release } = slotSession(saved ? undefined : slot, () =>
      openPresentationSession(saved ?? source),
    );
    const show = (next: SlideState) => {
      if (next.error !== undefined) onError(next.error);
      setState(next);
      if (next.opened) {
        const count = next.opened.slides.length;
        onDetails(
          readMessages()(
            msg`${plural({ count }, { one: part`${{ count }} slide`, other: part`${{ count }} slides` })}`,
          ),
        );
      }
    };
    show(session.state());
    const unsubscribe = session.subscribe(show);
    return () => {
      unsubscribe();
      release();
    };
  }, [source, saved, slot, onDetails, onError]);
  const original = saved ?? props.original;
  if (editing && project && original)
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <PowerPointEditor
          file={project}
          source={original}
          writable={writable}
          retire={!editable}
          onClose={(bytes) => {
            if (bytes) setSaved(bytes);
            setEditing(false);
          }}
        />
      </Suspense>
    );
  // SCIENT-FORK:END
  if (!opened) return <FileSurfaceLoading />;
  return (
    // SCIENT-FORK:START — Scient's reader draws the slides with its controls, sidebar and find.
    <div className="flex min-h-0 flex-1 flex-col">
      {project && editable && writable && original ? (
        <EditPresentationButton
          fileKey={officeReaderPlaceKey(project)}
          onEdit={() => setEditing(true)}
        />
      ) : null}
      <ScientOfficeReader
        document={{
          kind: "presentation",
          pages: opened.slides,
          paint: opened.paint,
          ...opened.reader,
        }}
        scrollRef={scroll}
        onError={onError}
        // SCIENT-FORK:END
        overlay={(index) => (
          <>
            {/* SCIENT-FORK: the slide's text, for selection, find and quotes. */}
            <SlideTextLayer index={index} text={opened.text} />
            {opened.slides[index]?.hidden ? (
              <div className="pointer-events-none absolute inset-0 bg-white/50" />
            ) : null}
            {failed[index] ? (
              <p
                role="status"
                className="absolute inset-0 flex items-center justify-center bg-background/80 p-4 text-xs text-foreground"
              >
                <T>This slide could not be drawn.</T>
              </p>
            ) : null}
          </>
        )}
        footer={(index) => {
          const slide = opened.slides[index];
          return slide?.notes || slide?.hidden ? (
            <div className="space-y-1 text-xs text-muted-foreground">
              {slide.hidden ? (
                <p>
                  <T>Hidden slide</T>
                </p>
              ) : null}
              {slide.notes ? (
                <p
                  role="note"
                  aria-label={gt`Speaker notes`}
                  className="select-text whitespace-pre-wrap break-words"
                >
                  {slide.notes}
                </p>
              ) : null}
            </div>
          ) : null;
        }}
      />
    </div>
  );
}
