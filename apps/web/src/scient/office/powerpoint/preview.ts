import { openPresentationSession, type Opened } from "~/components/files/office/Presentation";
import { slideOrder } from "./slides";
import { pack, type Parts } from "./package";

// A preview is also a fresh BetterOffice read-back. Never mutate the reader's cached handle.
export async function preview(parts: Parts, signal: AbortSignal, save = false) {
  const order = slideOrder(parts);
  const bytes = await pack(parts, save);
  signal.throwIfAborted();
  const session = openPresentationSession(bytes, true);
  return new Promise<{
    parts: Parts;
    opened: Pick<Opened, "slides" | "paint" | "editLayout"> & {
      reader: Pick<Opened["reader"], "thumbnail">;
    };
    bytes: ArrayBuffer;
    close: () => void;
  }>((resolve, reject) => {
    const deadline = setTimeout(abort, 60_000);
    function abort() {
      clearTimeout(deadline);
      session.close();
      reject(new Error("Preview cancelled"));
    }
    signal.addEventListener("abort", abort, { once: true });
    const unsubscribe = session.subscribe((state) => {
      if (!state.error && !state.opened) return;
      unsubscribe();
      clearTimeout(deadline);
      if (
        state.error ||
        !state.opened ||
        order.length !== state.opened.slides.length ||
        state.opened.slides.some((s, i) => s.part !== order[i])
      ) {
        abort();
        return;
      }
      resolve({ parts, opened: state.opened, bytes, close: session.close });
    });
  });
}
