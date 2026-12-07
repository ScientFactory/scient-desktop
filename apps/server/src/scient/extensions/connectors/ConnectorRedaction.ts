/**
 * Rewrite credential-bearing decoded JSON strings without changing other bytes/types/IDs; refuse
 * tainted numbers/unknown IDs or unverifiable input. Check escaped, percent/form, and base64
 * variants. Bound SSE by raw event bytes so encoded payloads cannot bypass limits.
 */
// SCIENT-FORK: owner Decision 2 (2026-12-07): every nonempty secret or cookie value is masked as a
// substring, however short; anything that cannot be masked in shape is withheld.
import { makeSseParser, type SseEvent, type SseSink } from "./ConnectorSse.ts";

export const REDACTED = "[redacted by Scient]";
const REDACTED_TOKEN = JSON.stringify(REDACTED);

/** One SSE event may not exceed this many upstream bytes. */
export const MAX_SSE_EVENT_BYTES = 4 * 1024 * 1024;

/** JSON nesting beyond this is refused rather than walked. */
export const MAX_JSON_DEPTH = 512;

/** Upper bound for an SSE `retry` value passed to the agent. */
const MAX_SSE_RETRY_MS = 600_000;

const PERCENT_DECODE_ROUNDS = 3;
/** Base64 of `length` bytes holds a run at least this long at any alignment. */
const base64RunFor = (length: number) => Math.ceil((length * 4) / 3) - 3;

/** The credentials one exchange applied or held, as matched against decoded text. */
export interface CredentialSet {
  /** Keys, tokens, passwords and cookie values: each nonempty one, matched anywhere. */
  readonly secrets: ReadonlyArray<string>;
  /** The same secrets as latin1 byte strings, for matching decoded base64. */
  readonly secretBytes: ReadonlyArray<string>;
}

/** Every nonempty secret and cookie value, each hidden wherever it appears, however short. */
export const credentialSet = (
  secrets: Iterable<string | undefined>,
  cookies: Iterable<string> = [],
): CredentialSet => {
  const unique = [
    ...new Set(
      [...secrets, ...cookies].filter(
        (secret): secret is string => secret !== undefined && secret.length > 0,
      ),
    ),
  ];
  return {
    secrets: unique,
    secretBytes: unique.map((value) => Buffer.from(value, "utf8").toString("latin1")),
  };
};

const containsAny = (text: string, values: ReadonlyArray<string>) =>
  values.some((value) => text.includes(value));

const hexValue = (code: number): number =>
  code >= 48 && code <= 57
    ? code - 48
    : code >= 65 && code <= 70
      ? code - 55
      : code >= 97 && code <= 102
        ? code - 87
        : -1;

/** Decodes every valid `%XX` byte sequence in one linear pass; malformed escapes stay. */
const percentDecode = (text: string): string => {
  if (!text.includes("%")) return text;
  const parts: string[] = [];
  const bytes: number[] = [];
  let start = 0;
  const flush = () => {
    if (bytes.length === 0) return;
    const buffer = Buffer.from(bytes);
    const decoded = buffer.toString("utf8");
    parts.push(decoded.includes("\uFFFD") ? buffer.toString("latin1") : decoded);
    bytes.length = 0;
  };
  let index = 0;
  while (index < text.length) {
    const high = index + 2 < text.length ? hexValue(text.charCodeAt(index + 1)) : -1;
    const low = high >= 0 ? hexValue(text.charCodeAt(index + 2)) : -1;
    if (text.charCodeAt(index) === 37 && high >= 0 && low >= 0) {
      if (bytes.length === 0) parts.push(text.slice(start, index));
      bytes.push(high * 16 + low);
      index += 3;
      start = index;
      continue;
    }
    flush();
    index += 1;
  }
  flush();
  parts.push(text.slice(start));
  return parts.join("");
};

/**
 * Percent decoding repeated until stable, plain and form-encoded; `undefined` when text is
 * still percent-encoded after three rounds, so it cannot be checked.
 */
const decodedVariants = (text: string): ReadonlyArray<string> | undefined => {
  const variants = new Set<string>([text]);
  const starts = text.includes("+") ? [text, text.replaceAll("+", " ")] : [text];
  for (const start of starts) {
    let current = start;
    variants.add(current);
    for (let round = 0; ; round += 1) {
      const next = percentDecode(current);
      if (next === current) break;
      if (round === PERCENT_DECODE_ROUNDS) return undefined;
      variants.add(next);
      current = next;
    }
  }
  return [...variants];
};

const isBase64Char = (code: number) =>
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  (code >= 48 && code <= 57) ||
  code === 43 ||
  code === 47 ||
  code === 45 ||
  code === 95;

const base64RunCarries = (run: string, credentials: CredentialSet): boolean => {
  const normalized = run.replaceAll("-", "+").replaceAll("_", "/");
  for (let shift = 0; shift < 4; shift += 1) {
    // Node decodes an unpadded final group, so the run's tail is not lost.
    const decoded = Buffer.from(normalized.slice(shift), "base64").toString("latin1");
    if (containsAny(decoded, credentials.secretBytes)) return true;
  }
  return false;
};

/**
 * True when any base64 or base64url run in `text`, decoded at each of its
 * possible alignments, contains a credential's bytes. Runs are found with a
 * single linear scan.
 */
const base64Carries = (text: string, credentials: CredentialSet): boolean => {
  const shortest = Math.min(...credentials.secretBytes.map((value) => value.length));
  const minRun = base64RunFor(shortest);
  let start = -1;
  for (let index = 0; index <= text.length; index += 1) {
    if (index < text.length && isBase64Char(text.charCodeAt(index))) {
      if (start === -1) start = index;
      continue;
    }
    if (start !== -1 && index - start >= minRun) {
      if (base64RunCarries(text.slice(start, index), credentials)) return true;
    }
    start = -1;
  }
  return false;
};

/**
 * Whether text carries a credential in any supported encoding, or holds encoding too deep to
 * check. The marker itself is not checked, but text that splits a secret around it is.
 */
export const isTainted = (text: string, credentials: CredentialSet): boolean => {
  if (credentials.secrets.length === 0 || text.length === 0) return false;
  if (text.includes(REDACTED)) {
    const parts = text.split(REDACTED);
    return (
      parts.some((part) => isTainted(part, credentials)) || isTainted(parts.join(""), credentials)
    );
  }
  const variants = decodedVariants(text);
  if (variants === undefined) return true;
  for (const variant of variants) {
    if (containsAny(variant, credentials.secrets)) return true;
    if (base64Carries(variant, credentials)) return true;
  }
  return false;
};

/** A string safe to show: the original, or the redaction marker. */
export const redactString = (text: string, credentials: CredentialSet): string =>
  isTainted(text, credentials) ? REDACTED : text;

/** A local program's credentials: its keys and sign-in cookies. */
export const programCredentials = (
  keys: Iterable<string>,
  cookies: Iterable<string> = [],
): CredentialSet => credentialSet(keys, cookies);

/** Each word carrying a credential in any encoding becomes the marker; one across words hides all. */
const redactWords = (text: string, credentials: CredentialSet): string => {
  if (credentials.secrets.length === 0) return text;
  const words = (segment: string) => {
    const parts = segment.split(/(\s+)/u);
    for (let index = 0; index < parts.length; index += 2)
      if (parts[index] !== "" && isTainted(parts[index]!, credentials)) parts[index] = REDACTED;
    return parts.join("");
  };
  const joined = text.split(REDACTED).map(words).join(REDACTED);
  return isTainted(joined, credentials) ? REDACTED : joined;
};

/**
 * Free text for people and agents (tool output, error output, messages), credentials hidden.
 * With `limit`, at most that much is shown, and never a piece of a credential the cut splits:
 * the word the cut splits is left out (a credential with spaces: all of it is checked first).
 */
export const redactText = (text: string, credentials: CredentialSet, limit?: number): string => {
  if (limit === undefined || text.length <= limit) return redactWords(text, credentials);
  if (credentials.secrets.some((value) => /\s/u.test(value)))
    return redactWords(text, credentials).slice(0, limit);
  const cut = text.slice(0, limit);
  return redactWords(/\s/u.test(text[limit]!) ? cut : cut.replace(/\S+$/u, ""), credentials);
};

/** A JSON value (a tool's parameter schema) with tainted strings replaced; undefined if unsafe. */
export const redactJsonValue = (value: unknown, credentials: CredentialSet): unknown => {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  const redacted = redactJsonText(text, credentials);
  return redacted === undefined ? undefined : (JSON.parse(redacted) as unknown);
};

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/**
 * Lexes the JSON string starting at `start` (its opening quote). Returns the
 * index after the closing quote and the decoded content, or `undefined` when
 * the string is malformed.
 */
const lexString = (
  text: string,
  start: number,
): { readonly end: number; readonly decoded: string } | undefined => {
  const parts: string[] = [];
  let index = start + 1;
  let chunkStart = index;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 34) {
      parts.push(text.slice(chunkStart, index));
      return { end: index + 1, decoded: parts.join("") };
    }
    if (code < 0x20) return undefined;
    if (code !== 92) {
      index += 1;
      continue;
    }
    parts.push(text.slice(chunkStart, index));
    const escape = text[index + 1];
    if (escape === undefined) return undefined;
    if (escape === "u") {
      const hex = text.slice(index + 2, index + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return undefined;
      parts.push(String.fromCharCode(Number.parseInt(hex, 16)));
      index += 6;
    } else {
      const decoded = ESCAPES[escape];
      if (decoded === undefined) return undefined;
      parts.push(decoded);
      index += 2;
    }
    chunkStart = index;
  }
  return undefined;
};

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

type Expect = "value" | "valueOrEnd" | "key" | "keyOrEnd" | "colon" | "commaOrEnd" | "done";

interface JsonToken {
  readonly kind: "string" | "number";
  readonly role: "key" | "value";
  /** The decoded string, or the exact number lexeme. */
  readonly content: string;
  /** The token exactly as it appears in the text. */
  readonly raw: string;
  /** The value of a JSON-RPC message's top-level `id` (a message is the document or a batch element). */
  readonly messageId: boolean;
  /**
   * JSON-RPC framing: `keep` for the envelope's fixed keys (also those of its `error`) and its
   * `"2.0"`, `refuse` for a `method` name, which cannot be replaced and stay a message.
   */
  readonly framing: "keep" | "refuse" | undefined;
}

const ENVELOPE_KEYS = new Set(["jsonrpc", "id", "method", "params", "result", "error"]);
const ERROR_KEYS = new Set(["code", "message", "data"]);

/** What to do with a token: copy it, replace it with the redaction marker, or refuse the document. */
type TokenAction = "keep" | "redact" | "refuse";

/**
 * Scan JSON iteratively to bound depth without building objects. Preserve unchanged bytes; refuse
 * malformed/overdeep input or any token visit that cannot be safely rewritten.
 */
const rewriteJson = (
  text: string,
  visit: (token: JsonToken) => TokenAction,
): string | undefined => {
  const out: string[] = [];
  const stack: Array<"{" | "["> = [];
  /** The most recent key of each open object (aligned with `stack`). */
  const keys: Array<string | undefined> = [];
  /** Whether an open object already has a key equal to the marker (aligned with `stack`). */
  const markedKeys: boolean[] = [];
  let expect: Expect = "value";
  let copyFrom = 0;
  let index = 0;
  const afterValue = (): Expect => (stack.length === 0 ? "done" : "commaOrEnd");
  const messageDepth = () =>
    stack[0] === "{" ? 1 : stack[0] === "[" && stack[1] === "{" ? 2 : undefined;
  const inMessage = () => stack.length === messageDepth() && stack.at(-1) === "{";
  const inMessageError = () => {
    const depth = messageDepth();
    return (
      depth !== undefined &&
      stack.length === depth + 1 &&
      stack.at(-1) === "{" &&
      keys[depth - 1] === "error"
    );
  };
  const framingOf = (isKey: boolean, decoded: string): JsonToken["framing"] => {
    if (isKey) {
      if (inMessage() && ENVELOPE_KEYS.has(decoded)) return "keep";
      return inMessageError() && ERROR_KEYS.has(decoded) ? "keep" : undefined;
    }
    if (!inMessage()) return undefined;
    if (keys.at(-1) === "jsonrpc" && decoded === "2.0") return "keep";
    return keys.at(-1) === "method" ? "refuse" : undefined;
  };
  const apply = (action: TokenAction, start: number, end: number): boolean => {
    if (action === "refuse") return false;
    if (action === "redact") {
      out.push(text.slice(copyFrom, start), REDACTED_TOKEN);
      copyFrom = end;
    }
    return true;
  };
  while (index < text.length) {
    const char = text[index]!;
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      index += 1;
      continue;
    }
    if (expect === "done") return undefined;
    switch (char) {
      case "{":
      case "[":
        if (expect !== "value" && expect !== "valueOrEnd") return undefined;
        if (stack.length >= MAX_JSON_DEPTH) return undefined;
        stack.push(char);
        keys.push(undefined);
        markedKeys.push(false);
        expect = char === "{" ? "keyOrEnd" : "valueOrEnd";
        index += 1;
        continue;
      case "}":
      case "]": {
        const open = char === "}" ? "{" : "[";
        const empty = char === "}" ? "keyOrEnd" : "valueOrEnd";
        if (stack.at(-1) !== open || (expect !== empty && expect !== "commaOrEnd")) {
          return undefined;
        }
        stack.pop();
        keys.pop();
        markedKeys.pop();
        expect = afterValue();
        index += 1;
        continue;
      }
      case ",":
        if (expect !== "commaOrEnd") return undefined;
        expect = stack.at(-1) === "{" ? "key" : "value";
        index += 1;
        continue;
      case ":":
        if (expect !== "colon") return undefined;
        expect = "value";
        index += 1;
        continue;
      case '"': {
        const isKey = expect === "key" || expect === "keyOrEnd";
        if (!isKey && expect !== "value" && expect !== "valueOrEnd") return undefined;
        const lexed = lexString(text, index);
        if (lexed === undefined) return undefined;
        const messageId = !isKey && inMessage() && keys.at(-1) === "id";
        const action = visit({
          kind: "string",
          role: isKey ? "key" : "value",
          content: lexed.decoded,
          raw: text.slice(index, lexed.end),
          messageId,
          framing: framingOf(isKey, lexed.decoded),
        });
        if (isKey && (action === "redact" || lexed.decoded === REDACTED)) {
          // Two keys turned into the marker would collapse into one.
          if (markedKeys.at(-1) === true) return undefined;
          markedKeys[markedKeys.length - 1] = true;
        }
        if (!apply(action, index, lexed.end)) return undefined;
        if (isKey) keys[keys.length - 1] = lexed.decoded;
        index = lexed.end;
        expect = isKey ? "colon" : afterValue();
        continue;
      }
      default: {
        if (expect !== "value" && expect !== "valueOrEnd") return undefined;
        const literal = ["true", "false", "null"].find((word) => text.startsWith(word, index));
        if (literal !== undefined) {
          index += literal.length;
          expect = afterValue();
          continue;
        }
        NUMBER.lastIndex = index;
        const number = NUMBER.exec(text);
        if (number === null) return undefined;
        const end = index + number[0].length;
        const action = visit({
          kind: "number",
          role: "value",
          content: number[0],
          raw: number[0],
          messageId: inMessage() && keys.at(-1) === "id",
          framing: undefined,
        });
        if (!apply(action, index, end)) return undefined;
        index = end;
        expect = afterValue();
        continue;
      }
    }
  }
  if (expect !== "done") return undefined;
  if (copyFrom === 0) return text;
  out.push(text.slice(copyFrom));
  return out.join("");
};

/** A JSON-RPC id as compared between request and response: kind plus exact content. */
const idKey = (token: Pick<JsonToken, "kind" | "content">) => `${token.kind}:${token.content}`;

/** The top-level JSON-RPC ids of a request body the agent sent (empty when it is not JSON). */
export const agentRequestIds = (body: string): ReadonlySet<string> => {
  const ids = new Set<string>();
  rewriteJson(body, (token) => {
    if (token.messageId) ids.add(idKey(token));
    return "keep";
  });
  return ids;
};

/**
 * The exact JSON text of a single request message's `id` (string or number,
 * as the agent wrote it), or `null` for notifications, batches and anything
 * that is not a JSON-RPC message. Refusals echo it without re-serializing, so
 * a large numeric id is never rounded.
 */
export const requestIdToken = (body: string): string => {
  if (!body.trimStart().startsWith("{")) return "null";
  let token: string | undefined;
  const valid = rewriteJson(body, (visited) => {
    if (visited.messageId && token === undefined) token = visited.raw;
    return "keep";
  });
  return valid === undefined || token === undefined ? "null" : token;
};

/**
 * Never change numeric types, framing or unknown message identity to redact a credential. Preserve
 * only an ID the agent sent; tainted strings become markers, tainted numbers, method names and
 * other IDs refuse the document. Untainted input stays byte-identical.
 */
export const redactJsonText = (
  text: string,
  credentials: CredentialSet,
  agentIds: ReadonlySet<string> = new Set(),
): string | undefined =>
  rewriteJson(text, (token) => {
    if (!isTainted(token.content, credentials)) return "keep";
    if (token.messageId) return agentIds.has(idKey(token)) ? "keep" : "refuse";
    if (token.framing !== undefined) return token.framing;
    return token.kind === "number" ? "refuse" : "redact";
  });

/** `redactJsonText`, with any sanitizer failure treated as unverifiable. */
export const safelyRedactJson = (
  text: string,
  credentials: CredentialSet,
  agentIds: ReadonlySet<string>,
): string | undefined => {
  try {
    return redactJsonText(text, credentials, agentIds);
  } catch {
    return undefined;
  }
};

export interface RedactionContext {
  /** Read for each event, so credentials a running exchange gains are covered too. */
  readonly credentials: CredentialSet;
  /** Top-level ids of the request the agent sent (`agentRequestIds`); empty for GET streams. */
  readonly agentIds: ReadonlySet<string>;
  /** A Scient-written JSON-RPC error carrying the agent's request id. */
  readonly refusal: string;
  /** Applied to each redacted JSON-RPC document, the refusal included (`discoveryFinisher`). */
  readonly finish?: ((document: string) => string) | undefined;
  /** Sees each redacted SSE payload, so the exchange knows which requests were answered. */
  readonly onMessage?: ((document: string) => void) | undefined;
}

const finished = (document: string, context: RedactionContext) =>
  context.finish === undefined ? document : context.finish(document);

export interface RenderedSseEvent {
  readonly rendered: string;
  /** Redacted JSON payload before `context.finish`, undefined when the event had empty/no data. */
  readonly redactedData: string | undefined;
  /** Final JSON payload after `context.finish`, undefined when the event had empty/no data. */
  readonly finishedData: string | undefined;
}

/**
 * Re-renders one dispatched event, also returning its redacted/finished JSON payload so callers
 * (such as bounded discovery exchanges) can inspect the matching reply without double-parsing.
 */
export const renderRedactedSseEvent = (
  event: SseEvent,
  context: RedactionContext,
): RenderedSseEvent | undefined => {
  const { credentials } = context;
  const lines: string[] = [];
  if (event.event !== undefined && !isTainted(event.event, credentials)) {
    lines.push(`event: ${event.event}`);
  }
  if (event.id !== undefined && !isTainted(event.id, credentials)) lines.push(`id: ${event.id}`);
  if (event.retry !== undefined && /^\d{1,6}$/.test(event.retry)) {
    const retry = Number(event.retry);
    if (retry <= MAX_SSE_RETRY_MS) lines.push(`retry: ${retry}`);
  }
  let redactedData: string | undefined;
  let finishedData: string | undefined;
  if (event.data !== undefined) {
    const data = event.data.join("\n");
    if (data.length === 0) {
      lines.push("data:");
    } else {
      const redacted = safelyRedactJson(data, credentials, context.agentIds);
      if (redacted === undefined) return undefined;
      redactedData = redacted;
      context.onMessage?.(redacted);
      finishedData = finished(redacted, context);
      // JSON keeps line breaks only in whitespace; each becomes its own data line.
      for (const line of finishedData.split(/\r\n|\r|\n/)) lines.push(`data: ${line}`);
    }
  }
  return {
    rendered: lines.length === 0 ? "" : `${lines.join("\n")}\n\n`,
    redactedData,
    finishedData,
  };
};

/** A complete JSON response body, redacted; anything unverifiable becomes the refusal. */
export const redactJsonStream = (
  body: ReadableStream<Uint8Array>,
  context: RedactionContext,
): ReadableStream<Uint8Array> => {
  const decoder = new TextDecoder();
  const parts: string[] = [];
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk) {
        parts.push(decoder.decode(chunk, { stream: true }));
      },
      flush(controller) {
        parts.push(decoder.decode());
        const redacted = safelyRedactJson(parts.join(""), context.credentials, context.agentIds);
        controller.enqueue(
          new TextEncoder().encode(finished(redacted ?? context.refusal, context)),
        );
      },
    }),
  );
};

/** The comment Scient sends in place of upstream comments. */
export const SSE_KEEPALIVE = ": keepalive\n";
const KEEPALIVE_BYTES = new TextEncoder().encode(SSE_KEEPALIVE);
/** At most one keepalive per window, and none when other output went out in it. */
export const SSE_KEEPALIVE_INTERVAL_MS = 1_000;

/**
 * Re-renders one dispatched event. Data must be JSON (or empty, as in a
 * resumption priming event) and is redacted; a tainted event name or id is
 * dropped; `retry` passes only as an integer within `MAX_SSE_RETRY_MS`.
 * Returns `undefined` when non-empty data is not verifiable JSON.
 */
const renderEvent = (event: SseEvent, context: RedactionContext): string | undefined =>
  renderRedactedSseEvent(event, context)?.rendered;

/**
 * Never echo upstream SSE comments; send only Scient keepalives. Replace unverifiable JSON or
 * raw-byte-oversized events with refusal and end the stream; count line terminators in the limit.
 */
export const redactEventStream = (
  body: ReadableStream<Uint8Array>,
  context: RedactionContext,
  now: () => number = () => performance.now(),
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const refusalEvent = encoder.encode(
    `event: message\ndata: ${finished(context.refusal, context)}\n\n`,
  );
  const parser = makeSseParser(MAX_SSE_EVENT_BYTES);
  let lastOutputAt = Number.NEGATIVE_INFINITY;

  const sinkFor = (controller: TransformStreamDefaultController<Uint8Array>): SseSink => {
    const emit = (bytes: Uint8Array) => {
      lastOutputAt = now();
      controller.enqueue(bytes);
    };
    return {
      onEvent: (event) => {
        const rendered = renderEvent(event, context);
        if (rendered === undefined) return false;
        if (rendered.length > 0) emit(encoder.encode(rendered));
        return true;
      },
      onComment: () => {
        if (now() - lastOutputAt >= SSE_KEEPALIVE_INTERVAL_MS) emit(KEEPALIVE_BYTES);
      },
    };
  };

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (parser.push(chunk, sinkFor(controller)) !== "continue") {
          controller.enqueue(refusalEvent);
          controller.terminate();
        }
      },
      flush(controller) {
        if (parser.end(sinkFor(controller)) !== "continue") controller.enqueue(refusalEvent);
      },
    }),
  );
};
