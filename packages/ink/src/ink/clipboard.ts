import type {
  InkClipboardPayload,
  InkDocument,
  InkPoint,
  InkSelection,
} from "@scientfactory/scientex/display";

// Chromium can discard custom formats on the trip through the OS.
// Only an opaque reference travels in HTML. Never interpret clipboard
// HTML as source, or guess from a match on visible text alone.
type Copy = {
  token: string;
  plain: string;
  payload: InkClipboardPayload;
  channel?: BroadcastChannel;
};
let recentCopy: Copy | undefined;
const normalize = (text: string) => text.replace(/\r\n?/gu, "\n");
const nonce = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const channelName = (token: string) => "scientex-clipboard-" + token;

// A private copy stays in memory. Only a holder of the random token
// in the same origin and storage partition can request its content.
type PrivateCopy = { token: string; plain: string; source: string };

function offerCopy({ token, plain, source }: PrivateCopy) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName(token));
  channel.onmessage = ({ data }) => {
    if (data?.plain === plain && typeof data.request === "string") {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped.
      channel.postMessage({ response: data.request, source });
    }
  };
  return channel;
}

// Called in the host's shared worker. All its ports share one slot, released
// on the next successful copy or when the last connected window closes.
let retained: BroadcastChannel | undefined;
export function serveInkClipboard(port: MessagePort) {
  port.onmessage = ({ data }: MessageEvent<PrivateCopy | null>) => {
    retained?.close();
    retained = data ? offerCopy(data) : undefined;
  };
}

function requestCopy(token: string, plain: string, apply: (source: string) => void) {
  const channel = new BroadcastChannel(channelName(token));
  const request = nonce();
  const timeout = window.setTimeout(() => channel.close(), 1500);
  channel.onmessage = ({ data }) => {
    if (data?.response !== request || typeof data.source !== "string") return;
    channel.onmessage = null;
    clearTimeout(timeout);
    channel.close();
    apply(data.source);
  };
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped.
  channel.postMessage({ request, plain: normalize(plain) });
}

type Range = { from: InkPoint; to: InkPoint };
interface ClipboardState {
  paper: InkDocument;
  version: InkDocument["revision"];
  active: InkPoint | undefined;
  selection: InkSelection | undefined;
  locked: boolean;
}
export function bindClipboard(
  input: HTMLTextAreaElement,
  read: () => ClipboardState,
  focused: () => boolean,
  clipboardPort?: MessagePort,
) {
  function currentClipboardRange({ selection, active }: ClipboardState): Range | null {
    if (selection) return { from: selection.from, to: selection.to };
    if (!active) return null;
    const from = Math.min(input.selectionStart, input.selectionEnd);
    const to = Math.max(input.selectionStart, input.selectionEnd);
    return {
      from: { block: active.block, field: active.field, caret: from },
      to: { block: active.block, field: active.field, caret: to },
    };
  }

  function copy(e: ClipboardEvent, cut: boolean) {
    const state = read();
    const { paper, version, active, selection, locked } = state;
    if (cut && locked) {
      e.preventDefault();
      return;
    }
    if (!paper.clipboard || !e.clipboardData) return;
    const range = currentClipboardRange(state);
    if (!range) return;
    if (
      selection?.unit === undefined &&
      range.from.block === range.to.block &&
      range.from.field === range.to.field &&
      range.from.caret === range.to.caret
    )
      return;
    const payload = paper.clipboard(version, range.from, range.to, selection?.unit);
    if (!payload) return;
    e.preventDefault();
    const markup = payload.markup ?? payload.tableMarkup;
    // Never remove a structured selection if only a flattened copy is available.
    if (cut && (payload.localOnly || (selection && !markup))) return;
    e.clipboardData.setData("text/plain", payload.plain);
    let html = payload.html;
    let nextCopy: Copy | undefined;
    let privateCopy: PrivateCopy | null = null;
    if (
      payload.localOnly ||
      (html && markup !== undefined && markup !== payload.plain && markup.length <= 1_000_000)
    ) {
      html ||= "<span></span>";
      const source = payload.localOnly && paper.localClipboardSource?.(payload);
      const token = (source ? "local-" : "") + nonce();
      nextCopy = { token, plain: normalize(payload.plain), payload };
      if (source) privateCopy = { token, plain: nextCopy.plain, source };
      html = html.replace(/^<([a-z0-9]+)/iu, '<$1 data-scientex-copy="' + token + '"');
    }
    if (markup !== undefined) e.clipboardData.setData("application/x-scientex", markup);
    if (html) e.clipboardData.setData("text/html", html);

    if (cut) {
      let removed;
      if (selection?.cells) removed = paper.replaceCells?.(version, range.from, range.to, "");
      else if (selection) {
        removed = paper.replaceSelection?.(version, range.from, range.to, "", selection.unit);
      } else if (active) {
        const orig = paper.block(active.block).fields[active.field]!.text;
        const nextText = orig.slice(0, range.from.caret) + orig.slice(range.to.caret);
        removed = paper.replace(version, { ...active, caret: range.from.caret }, nextText);
      }
      if (!removed) {
        e.clipboardData.clearData();
        return;
      }
    }
    recentCopy?.channel?.close();
    recentCopy = nextCopy;
    // Keep a live responder for standalone hosts and during worker startup.
    if (privateCopy && nextCopy) {
      const channel = offerCopy(privateCopy);
      if (channel) nextCopy.channel = channel;
    }
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A worker MessagePort has one peer.
    clipboardPort?.postMessage(privateCopy);
  }
  input.oncopy = (e) => copy(e, false);
  input.oncut = (e) => copy(e, true);
  input.onpaste = (e) => {
    const state = read();
    const { paper, version, locked } = state;
    if (locked || !paper.paste || !e.clipboardData) return;
    const plain = e.clipboardData.getData("text/plain");
    const html = e.clipboardData.getData("text/html");
    const custom = e.clipboardData.getData("application/x-scientex");
    const cached =
      recentCopy &&
      (!custom ||
        custom === recentCopy.payload.markup ||
        custom === recentCopy.payload.tableMarkup) &&
      html.includes('data-scientex-copy="' + recentCopy.token + '"') &&
      normalize(plain) === recentCopy.plain
        ? recentCopy.payload
        : undefined;
    if (!cached && !custom && e.isTrusted) {
      const token = /\bdata-scientex-copy="(local-\d{1,10}(?:-\d{1,10}){3})"/u.exec(html)?.[1];
      if (token) {
        // Do not replace a selection with flattened text if its sender
        // has gone away, or insert at a caret that moved while awaiting it.
        e.preventDefault();
        const range = currentClipboardRange(state);
        if (
          typeof BroadcastChannel === "undefined" ||
          !range ||
          state.selection?.cells ||
          (state.selection?.unit !== "block" && paper.block(range.from.block).table)
        )
          return;
        requestCopy(token, plain, (source) => {
          const now = read();
          const target = currentClipboardRange(now);
          if (
            !input.isConnected ||
            !focused() ||
            now.locked ||
            now.paper !== paper ||
            now.version !== version ||
            now.selection !== state.selection ||
            !target ||
            target.from.block !== range.from.block ||
            target.from.field !== range.from.field ||
            target.from.caret !== range.from.caret ||
            target.to.block !== range.to.block ||
            target.to.field !== range.to.field ||
            target.to.caret !== range.to.caret
          )
            return;
          paper.paste?.(
            version,
            range.from,
            range.to,
            { plain, markup: source, block: true },
            state.selection?.unit,
          );
        });
        return;
      }
    }
    const markup = custom || cached?.markup || cached?.tableMarkup;
    if (state.selection?.cells) {
      e.preventDefault();
      if (cached?.localOnly) return;
      paper.replaceCells?.(
        version,
        state.selection.from,
        state.selection.to,
        plain,
        markup || undefined,
      );
      return;
    }
    if (!markup && !cached) {
      // Ordinary paste can use the native input. Punctuation that needs
      // quoting must be handled before the input loses the source range.
      if (/[%&_#${}^~]/u.test(plain)) {
        const range = currentClipboardRange(state);
        if (range && paper.paste(version, range.from, range.to, { plain }, state.selection?.unit))
          e.preventDefault();
      }
      return;
    }
    const range = currentClipboardRange(state);
    if (!range) return;
    // A failed structured paste must not silently insert flattened cells
    // or the concatenated numerator and denominator as ordinary prose.
    if (
      paper.paste(
        version,
        range.from,
        range.to,
        cached ?? { plain, ...(markup ? { markup } : {}), ...(html ? { html } : {}) },
        state.selection?.unit,
      ) ||
      cached?.localOnly ||
      cached?.block ||
      !plain ||
      /\$|\\(?:begin\{|[([])/u.test(markup ?? "") ||
      state.selection ||
      (paper.block(range.from.block).table && /[\t\r\n]/u.test(plain))
    )
      e.preventDefault();
  };
}
