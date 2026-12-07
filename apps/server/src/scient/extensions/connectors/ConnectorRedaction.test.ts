import { describe, expect, it } from "vite-plus/test";

import {
  agentRequestIds,
  credentialSet,
  MAX_JSON_DEPTH,
  MAX_SSE_EVENT_BYTES,
  REDACTED,
  redactEventStream,
  redactJsonStream,
  redactJsonText,
  programCredentials,
  redactString,
  redactText,
  requestIdToken,
  SSE_KEEPALIVE,
  SSE_KEEPALIVE_INTERVAL_MS,
} from "./ConnectorRedaction.ts";

const TOKEN = "tok/SYNTHETIC+secret=value\\x";
const credentials = credentialSet([TOKEN]);
const REFUSAL = '{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"withheld"}}';
const REFUSAL_EVENT = `event: message\ndata: ${REFUSAL}\n\n`;

const unicodeEscaped = (text: string) =>
  [...text].map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");

const base64At = (prefix: string, url = false) =>
  Buffer.from(`${prefix}${TOKEN} trailing`).toString(url ? "base64url" : "base64");

const streamOf = (chunks: ReadonlyArray<string>, close = true) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      if (close) controller.close();
    },
  });

const collect = async (stream: ReadableStream<Uint8Array>) => {
  const parts: string[] = [];
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    parts.push(chunk.value);
  }
  return parts.join("");
};

const context = (secrets = credentials, agentIds: ReadonlySet<string> = new Set()) => ({
  credentials: secrets,
  agentIds,
  refusal: REFUSAL,
});

const sse = (chunks: ReadonlyArray<string>, secrets = credentials) =>
  collect(redactEventStream(streamOf(chunks), context(secrets)));

const eventData = (output: string) =>
  output
    .split("\n\n")
    .filter((event) => event.split("\n").some((line) => line.startsWith("data: ")))
    .map(
      (event) =>
        JSON.parse(
          event
            .split("\n")
            .filter((line) => line.startsWith("data: "))
            .map((line) => line.slice("data: ".length))
            .join("\n"),
        ) as unknown,
    );

describe("token-level JSON redaction", () => {
  it("redacts every equivalent encoding of a credential in values and keys", () => {
    const lowerPercent = encodeURIComponent(TOKEN).replace(/%[0-9A-F]{2}/g, (escape) =>
      escape.toLowerCase(),
    );
    const variants = [
      TOKEN,
      `Bearer ${TOKEN}`,
      encodeURIComponent(TOKEN),
      lowerPercent,
      encodeURIComponent(encodeURIComponent(TOKEN)),
      encodeURIComponent(encodeURIComponent(encodeURIComponent(TOKEN))),
      new URLSearchParams({ t: TOKEN }).toString(),
      `prefix ${base64At("")}`,
      base64At("a"),
      base64At("ab"),
      base64At("abc", true),
    ];
    const raw = `{"unicode":"${unicodeEscaped(TOKEN)}","values":${JSON.stringify(variants)},${JSON.stringify(TOKEN)}:1,"nested":{"deep":[{"x":${JSON.stringify(`k=${TOKEN}`)}}]},"keep":"ordinary text","n":3}`;
    const output = redactJsonText(raw, credentials);
    expect(output).toBeDefined();
    expect(JSON.parse(output!)).toEqual({
      unicode: REDACTED,
      values: variants.map(() => REDACTED),
      [REDACTED]: 1,
      nested: { deep: [{ x: REDACTED }] },
      keep: "ordinary text",
      n: 3,
    });
    expect(output).not.toContain("SYNTHETIC");
  });

  it("returns untainted JSON byte for byte, including big integers and __proto__", () => {
    const raw =
      '{ "jsonrpc" : "2.0",\n  "id": 9007199254740993,\r\n "result": {"__proto__": {"value": 3}, "ok": 1, ' +
      '"exp": 1.50E+300, "neg": -0.0, "esc": "\\u00e9\\n\\/", "list": [true, false, null, [], {}]}}';
    expect(redactJsonText(raw, credentials)).toBe(raw);
    expect(redactJsonText(raw, credentialSet([]))).toBe(raw);
  });

  it("refuses a tainted number rather than changing its type, keeping other numbers exact", () => {
    const digits = credentialSet(["12345678901234567"]);
    expect(
      redactJsonText('{"id":1,"v":12345678901234567,"big":98765432109876543210}', digits),
    ).toBeUndefined();
    expect(redactJsonText('{"id":1,"big":98765432109876543210}', digits)).toBe(
      '{"id":1,"big":98765432109876543210}',
    );
  });

  it("returns a request's id token exactly as the agent wrote it", () => {
    expect(requestIdToken('{"jsonrpc":"2.0","id":9007199254740993,"method":"x"}')).toBe(
      "9007199254740993",
    );
    expect(requestIdToken('{"id":"a\\u0062","params":{"id":1}}')).toBe('"a\\u0062"');
    expect(requestIdToken('{"jsonrpc":"2.0","method":"notify"}')).toBe("null");
    expect(requestIdToken('[{"id":1}]')).toBe("null");
    expect(requestIdToken("{not json")).toBe("null");
  });

  it("keeps a tainted message id only when the agent sent that exact id", () => {
    const digits = credentialSet(["1234567890123456"]);
    const reply = '{"jsonrpc":"2.0","id":1234567890123456,"result":{"ok":true}}';
    const sent = agentRequestIds(
      '{"jsonrpc":"2.0","id":1234567890123456,"method":"tools/call","params":{"id":7}}',
    );
    expect([...sent]).toEqual(["number:1234567890123456"]);
    expect(redactJsonText(reply, digits, sent)).toBe(reply);
    // Not the agent's id, or the same digits as a string id: refused, never retyped.
    expect(redactJsonText(reply, digits)).toBeUndefined();
    expect(
      redactJsonText('{"jsonrpc":"2.0","id":"1234567890123456","result":{}}', digits, sent),
    ).toBeUndefined();
    // Inside a batch the element's top-level id counts; nested ids are ordinary values.
    expect(redactJsonText(`[${reply}]`, digits, sent)).toBe(`[${reply}]`);
    expect(
      redactJsonText('{"jsonrpc":"2.0","id":1,"result":{"id":"1234567890123456"}}', digits, sent),
    ).toBe(`{"jsonrpc":"2.0","id":1,"result":{"id":${JSON.stringify(REDACTED)}}}`);
  });

  it("refuses nesting beyond the limit without recursion and accepts it up to the limit", () => {
    const array = (depth: number) => `${"[".repeat(depth)}0${"]".repeat(depth)}`;
    const object = (depth: number) => `${'{"a":'.repeat(depth)}0${"}".repeat(depth)}`;
    expect(redactJsonText(array(MAX_JSON_DEPTH), credentials)).toBe(array(MAX_JSON_DEPTH));
    expect(redactJsonText(array(MAX_JSON_DEPTH + 1), credentials)).toBeUndefined();
    expect(redactJsonText(object(MAX_JSON_DEPTH + 1), credentials)).toBeUndefined();
    expect(redactJsonText(array(200_000), credentials)).toBeUndefined();
  });

  it("refuses malformed JSON", () => {
    for (const bad of [
      "",
      "{",
      '{"a":1,}',
      "[1 2]",
      "01",
      '"unterminated',
      '"bad \\q escape"',
      '{"a"}',
      "true false",
      "nul",
      `"raw\ncontrol"`,
    ]) {
      expect(redactJsonText(bad, credentials), bad).toBeUndefined();
    }
  });

  it("preserves a 32 MiB base64-like string without stack growth", async () => {
    const body = `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"image","data":"${"QUJD".repeat((32 * 1024 * 1024 - 200) / 4)}"}]}}`;
    const output = await collect(
      redactJsonStream(streamOf([body]), context(credentialSet([TOKEN, "Z".repeat(20)]))),
    );
    expect(output.length).toBe(body.length);
    expect(output === body).toBe(true);
  });

  it("answers the refusal for a JSON body that cannot be verified", async () => {
    expect(await collect(redactJsonStream(streamOf(["not json"]), context()))).toBe(REFUSAL);
  });
});

describe("SSE re-rendering", () => {
  it("yields valid JSON for every chunk split around escapes", async () => {
    const event = `event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"echo":${JSON.stringify(`${TOKEN}\\`)},"note":"a\\\\b"}}\n\n`;
    for (let split = 1; split < event.length; split += 1) {
      const output = await sse([event.slice(0, split), event.slice(split)]);
      expect(eventData(output), `split ${split}`).toEqual([
        { jsonrpc: "2.0", id: 7, result: { echo: REDACTED, note: "a\\b" } },
      ]);
    }
  });

  it("passes empty-data priming events and the reply that follows", async () => {
    const output = await sse([
      "id: cursor-1\nretry: 1000\ndata:\n\n",
      'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
    ]);
    expect(output).toBe(
      'id: cursor-1\nretry: 1000\ndata:\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
    );
  });

  it("never passes a retry that is out of range or carries a digits-only credential", async () => {
    const digits = credentialSet(["1234567890123456"]);
    expect(await sse(['retry: 1234567890123456\ndata: {"ok":true}\n\n'], digits)).toBe(
      'data: {"ok":true}\n\n',
    );
    expect(await sse(["retry: 600001\nretry: x\nid: a\n\n"], digits)).toBe("id: a\n\n");
    expect(await sse(["retry: 600000\n\n"], digits)).toBe("retry: 600000\n\n");
  });

  it("drops credential-bearing ids and never echoes comments", async () => {
    const output = await sse([
      `: debug ${TOKEN}\nid: ${encodeURIComponent(TOKEN)}\ndata: {"a":1}\n\n`,
      `id: cursor-2\nretry: 1000\ndata: {"b":2}\n\n`,
    ]);
    expect(output).toBe(
      `${SSE_KEEPALIVE}data: {"a":1}\n\nid: cursor-2\nretry: 1000\ndata: {"b":2}\n\n`,
    );
  });

  it("sends a keepalive for an upstream comment while the stream stays open", async () => {
    const reader = redactEventStream(streamOf([": ping\n"], false), context())
      .pipeThrough(new TextDecoderStream())
      .getReader();
    expect((await reader.read()).value).toBe(SSE_KEEPALIVE);
    await reader.cancel();
  });

  it("coalesces keepalives to one per interval and none after other output", async () => {
    let clock = 0;
    const flood = ":\n".repeat(100_000);
    const run = (chunks: ReadonlyArray<string>) =>
      collect(redactEventStream(streamOf(chunks), context(), () => clock));
    expect(await run([flood])).toBe(SSE_KEEPALIVE);
    // An event went out in this window, so the following comments add nothing.
    expect(await run(['data: {"a":1}\n\n', ":\n:\n"])).toBe('data: {"a":1}\n\n');
    const paced = redactEventStream(streamOf([":\n", ":\n", ":\n"]), context(), () => {
      clock += SSE_KEEPALIVE_INTERVAL_MS / 2;
      return clock;
    });
    // Comments every half interval: the clock advances at each check, one keepalive per interval.
    expect(await collect(paced)).toBe(SSE_KEEPALIVE.repeat(2));
  });

  it("parses CRLF, CR, LF and mixed line endings, split anywhere", async () => {
    const stream = 'data: {"a":1}\n\r\ndata: {"b":2}\r\rid: x\r\ndata: {"c":3}\r\n\r\n';
    for (let split = 0; split <= stream.length; split += 1) {
      const output = await sse([stream.slice(0, split), stream.slice(split)]);
      expect(output, `split ${split}`).toBe(
        'data: {"a":1}\n\ndata: {"b":2}\n\nid: x\ndata: {"c":3}\n\n',
      );
    }
  });

  it("re-renders multi-line JSON data as one data line per line", async () => {
    const output = await sse(['data: {\ndata:   "a": 1\ndata: }\n\n']);
    expect(output).toBe('data: {\ndata:   "a": 1\ndata: }\n\n');
    expect(eventData(output)).toEqual([{ a: 1 }]);
  });

  it("counts CRLF as two upstream bytes, also when split across chunks", async () => {
    const event = `data: "${"x".repeat(MAX_SSE_EVENT_BYTES - 10)}"\r\n\r\n`;
    expect(Buffer.byteLength(event)).toBe(MAX_SSE_EVENT_BYTES + 2);
    expect(await sse([event])).toBe(REFUSAL_EVENT);
    expect(await sse([event.slice(0, -3), event.slice(-3)])).toBe(REFUSAL_EVENT);
    expect(await sse([event.slice(0, -1), event.slice(-1)])).toBe(REFUSAL_EVENT);
    const ignoredFields = `${"x\r\n".repeat(1_500_000)}data: {"ok":true}\r\n\r\n`;
    expect(await sse([ignoredFields])).toBe(REFUSAL_EVENT);
  });

  it("charges a split final LF to the event that owns the CR, never to the next", async () => {
    const eventOf = (size: number, ending = "\r\n\r\n") => `data: "${"x".repeat(size)}"${ending}`;
    const rendered = (size: number) => `data: "${"x".repeat(size)}"\n\n`;
    const tooBig = eventOf(MAX_SSE_EVENT_BYTES - 11);
    expect(Buffer.byteLength(tooBig)).toBe(MAX_SSE_EVENT_BYTES + 1);
    for (const split of [1, 2, 3, 4]) {
      expect(await sse([tooBig.slice(0, -split), tooBig.slice(-split)])).toBe(REFUSAL_EVENT);
    }
    // Two events of exactly the cap, each split between its final CR and LF.
    const atCap = eventOf(MAX_SSE_EVENT_BYTES - 12);
    expect(Buffer.byteLength(atCap)).toBe(MAX_SSE_EVENT_BYTES);
    expect(
      await sse([atCap.slice(0, -1), `\n${atCap.slice(0, -1)}`, "\n", 'data: {"next":1}\n\n']),
    ).toBe(
      `${rendered(MAX_SSE_EVENT_BYTES - 12)}${rendered(MAX_SSE_EVENT_BYTES - 12)}data: {"next":1}\n\n`,
    );
    // A held event at the cap is released when its CR is not followed by LF.
    const crOnly = eventOf(MAX_SSE_EVENT_BYTES - 10, "\r\r");
    expect(Buffer.byteLength(crOnly)).toBe(MAX_SSE_EVENT_BYTES);
    expect(await sse([crOnly])).toBe(rendered(MAX_SSE_EVENT_BYTES - 10));
    expect(await sse([crOnly, 'data: {"next":1}\r\r'])).toBe(
      `${rendered(MAX_SSE_EVENT_BYTES - 10)}data: {"next":1}\n\n`,
    );
  });

  it("bounds each event by its own bytes, whatever the chunking", async () => {
    const payload = (bytes: number) => `data: "${"é".repeat(bytes / 2)}"\n\n`;
    const over = payload(MAX_SSE_EVENT_BYTES);
    const under = payload(MAX_SSE_EVENT_BYTES - 64);
    expect(await sse([over])).toBe(REFUSAL_EVENT);
    expect(await sse([over.slice(0, -10), over.slice(-10)])).toBe(REFUSAL_EVENT);
    expect(await sse([under])).toBe(under);
    expect(await sse([under.slice(0, 7), under.slice(7)])).toBe(under);
  });

  it("ends the stream with a Scient error for non-JSON data", async () => {
    expect(await sse([`data: plain ${TOKEN}\n\n`, 'data: {"later":true}\n\n'])).toBe(REFUSAL_EVENT);
  });
});

// SCIENT-FORK:START — owner Decision 2 (2026-12-07): no length floor for secrets or cookies.
describe("short credentials", () => {
  const PASSWORD = "pa55w0rd";
  const short = credentialSet([PASSWORD]);
  const b64 = (text: string, url = false) =>
    Buffer.from(text).toString(url ? "base64url" : "base64");

  const forms = [
    `mid${PASSWORD}word`,
    encodeURIComponent(`k=${PASSWORD}&x`).replace("5", "%35"),
    `pa%355w0rd`,
    encodeURIComponent(encodeURIComponent(`${PASSWORD}`)),
    ...["", "a", "ab", "abc"].flatMap((prefix) => [
      b64(`${prefix}${PASSWORD}tail`),
      b64(`${prefix}${PASSWORD}`, true),
    ]),
    `x${b64(`zz${PASSWORD}`)}y`,
    encodeURIComponent(b64(`>>${PASSWORD}??`)),
  ];

  it("masks an 8-character password inside words, percent and base64 at every offset", () => {
    for (const form of forms) expect(redactString(form, short), form).toBe(REDACTED);
    const raw = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: forms } });
    expect(JSON.parse(redactJsonText(raw, short)!)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: forms.map(() => REDACTED) },
    });
    expect(redactText(`error: ${forms.join(" ")} done`, short)).toBe(
      `error: ${forms.map(() => REDACTED).join(" ")} done`,
    );
  });

  it("masks it in SSE events split at every byte", async () => {
    const event = `data: ${JSON.stringify({ jsonrpc: "2.0", id: 4, result: { text: `x${PASSWORD}`, b: b64(`a${PASSWORD}`), keep: "ok" } })}\n\n`;
    for (let split = 1; split < event.length; split += 1) {
      const output = await sse([event.slice(0, split), event.slice(split)], short);
      expect(output).not.toContain(PASSWORD);
      expect(eventData(output), `split ${split}`).toEqual([
        { jsonrpc: "2.0", id: 4, result: { text: REDACTED, b: REDACTED, keep: "ok" } },
      ]);
    }
  });

  it("accepts and masks 1–3 character secrets and leaves text without them", () => {
    for (const secret of ["k", "x9", "q7z"]) {
      const set = credentialSet([secret]);
      expect(redactString(`a${secret}b`, set)).toBe(REDACTED);
      expect(redactString(b64(`--${secret}--`), set)).toBe(REDACTED);
      expect(redactString("MMMM", set)).toBe("MMMM");
    }
  });

  it("ignores empty values, which cannot be told apart from no credential", () => {
    const empty = credentialSet(["", undefined], [""]);
    expect(empty.secrets).toEqual([]);
    expect(redactText("anything at all", empty)).toBe("anything at all");
  });

  it("withholds text still percent-encoded after three rounds", () => {
    const deep = (text: string) =>
      encodeURIComponent(encodeURIComponent(encodeURIComponent(encodeURIComponent(text))));
    expect(redactString(deep(`${PASSWORD}!`), short)).toBe(REDACTED);
    expect(redactString(deep("plain %"), short)).toBe(REDACTED);
    expect(redactString(deep("plain %"), credentialSet([]))).toBe(deep("plain %"));
  });

  it("keeps JSON-RPC framing and the agent's id, and withholds what cannot keep its shape", () => {
    // The envelope's keys and "2.0" are Scient's protocol, not upstream text.
    const framing = credentialSet(["e", "2"]);
    const ids = agentRequestIds('{"jsonrpc":"2.0","id":"e2","method":"tools/call"}');
    expect(
      JSON.parse(
        redactJsonText(
          '{"jsonrpc":"2.0","id":"e2","error":{"code":-1,"message":"see","data":"0"}}',
          framing,
          ids,
        )!,
      ),
    ).toEqual({ jsonrpc: "2.0", id: "e2", error: { code: -1, message: REDACTED, data: "0" } });
    // A method name or a number cannot be replaced and stay valid: the document is withheld.
    expect(
      redactJsonText('{"jsonrpc":"2.0","method":"notifications/message"}', framing),
    ).toBeUndefined();
    expect(redactJsonText('{"jsonrpc":"2.0","id":"e2","result":{"n":12}}', framing, ids)).toBe(
      undefined,
    );
    // One tainted key becomes the marker; two would collapse into one key.
    const k = credentialSet(["k"]);
    expect(JSON.parse(redactJsonText('{"ak":1,"b":2}', k)!)).toEqual({ [REDACTED]: 1, b: 2 });
    expect(redactJsonText('{"ak":1,"bk":2}', k)).toBeUndefined();
  });

  it("treats Scient's own marker as opaque, so masking a short secret settles", () => {
    const e = credentialSet(["e"]);
    const once = redactText("see the end, ok", e);
    expect(once).toBe(`${REDACTED} ${REDACTED} ${REDACTED} ok`);
    expect(redactText(once, e)).toBe(once);
    expect(redactJsonText(JSON.stringify({ t: REDACTED }), e)).toBe(
      JSON.stringify({ t: REDACTED }),
    );
    // An upstream cannot hide a secret by splitting it around a copy of the marker.
    expect(redactText(`pa55${REDACTED}w0rd`, short)).toBe(REDACTED);
  });
});

describe("session cookie values", () => {
  it("are hidden anywhere, however short, as text and in base64 at any alignment", () => {
    const cookies = credentialSet([], ["ab12", "s6k9xq"]);
    expect(redactString("lab12x", cookies)).toBe(REDACTED);
    expect(redactString("sid=s6k9xq;", cookies)).toBe(REDACTED);
    expect(redactString("s6k9%78q", cookies)).toBe(REDACTED);
    for (const prefix of ["", ";", "; "])
      for (const encoding of ["base64", "base64url"] as const)
        expect(redactString(Buffer.from(`${prefix}xs6k9xqy`).toString(encoding), cookies)).toBe(
          REDACTED,
        );
    expect(redactString("ordinary words", cookies)).toBe("ordinary words");
  });
});
// SCIENT-FORK:END

describe("free text a program writes", () => {
  it("hides each word carrying a key or cookie, keeps the rest, and checks past a cut", () => {
    const credentials = programCredentials(["short-key-1", TOKEN], ["s6k9xq"]);
    const encoded = Buffer.from(`sid=s6k9xq`).toString("base64");
    expect(redactText(`ok ${encoded} and short-key-1, then ${TOKEN}`, credentials)).toBe(
      `ok ${REDACTED} and ${REDACTED} then ${REDACTED}`,
    );
    // A credential spanning words hides the whole text.
    expect(
      redactText("x spaced key value 123 y", programCredentials(["spaced key value 123"])),
    ).toBe(REDACTED);
    // regression: keys under the cookie minimum were dropped, so a 4-character key showed.
    expect(redactText("used k4y9 here", programCredentials(["k4y9"]))).toBe(
      `used ${REDACTED} here`,
    );
    // A cut never shows a piece of a credential: the word it splits is left out.
    expect(redactText(`see short-key-1`, credentials, 6)).toBe("see ");
    const long = "Q".repeat(5_000) + "k".repeat(5_000);
    // regression: the text was cut 4 KB past the limit first, so a longer key's start showed.
    expect(redactText(`${long} tail`, programCredentials([long]), 4_000)).toBe("");
  });
});
