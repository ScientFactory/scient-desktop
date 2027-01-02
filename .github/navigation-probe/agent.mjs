#!/usr/bin/env node
// A synthetic ACP v1 agent. No model, no network. It answers from fixed text at a fixed pace and
// writes the wall-clock time of each protocol step to FIRST_ANSWER_LOG-style file argv[2].
import * as fs from "node:fs";
import * as crypto from "node:crypto";
import * as readline from "node:readline";

const log = process.argv[2];
const pid = process.pid;
const mark = (step, extra = {}) =>
  fs.appendFileSync(log, `${JSON.stringify({ step, at: performance.timeOrigin + performance.now(), pid, ...extra })}\n`);
fs.appendFileSync(log, `${JSON.stringify({ step: "spawned", at: performance.timeOrigin, pid })}\n`);

const TTFT_MS = 300; // fixed provider thinking time, the same for every product and turn
const WORDS = 3;
const GAP_MS = 60; // 3 words every 60 ms, 50 words a second
const sentence = (n) =>
  Array.from({ length: n }, (_, i) => "the reader keeps one cursor per file so a second pass never sees a half written row".split(" ")[i % 17]).join(" ");
const para = (lead, n) => `${lead} ${sentence(n)}.`;
export const ANSWERS = {
  short: "Yes, the cache is safe to clear while the app is closed. ENDMARK",
  answer: [
    para("Start with the cache owner, because", 40),
    para("The second point is that", 45),
    `- ${sentence(14)}\n- ${sentence(16)}\n- ${sentence(12)}`,
    para("After that,", 50),
    para("When the owner closes,", 45),
    para("A retry then", 40),
    `${para("In short,", 30)} ENDMARK`,
  ].join("\n\n"),
};
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const models = { currentModelId: "showcase", availableModels: [{ modelId: "showcase", name: "Showcase" }] };
const cancelled = new Set();
let wake;
let current;

async function handle({ method, params = {} }) {
  switch (method) {
    case "initialize":
      return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [], agentInfo: { name: "first-answer", version: "1" } };
    case "session/new":
      return { sessionId: crypto.randomUUID(), models };
    case "session/load":
    case "session/resume":
      return { models };
    case "session/prompt": {
      const text = (params.prompt ?? []).map((part) => part.text ?? "").join("\n");
      const token = /probe-(short)-(\d+)/.exec(text) ?? /probe-(child)-(\d+)/.exec(text) ?? /probe-(answer)-(\d+)/.exec(text);
      current=token?.[0];
      mark("prompt", { token: token?.[0] ?? null, chars: text.length });
      const words = (token?.[1]==="short"?ANSWERS.short:(ANSWERS.answer.replace("ENDMARK","")+"\n\n").repeat(10)).match(/\S+\s*/g);
      await sleep(TTFT_MS);
      for (let at = 0; at < words.length; at += WORDS) {
        if (at > 0) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, GAP_MS);
            wake = () => {clearTimeout(timer); resolve()};
          });
          wake = undefined;
        }
        if (cancelled.delete(params.sessionId)) { await sleep(token?.[1]==="child" ? (Math.floor(Number(token[2])/10)%2 ? 425 : 0) : 40);
          mark("cancelled",{token:current}); return { stopReason: "cancelled" }; }
        send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: words.slice(at, at + WORDS).join("") } } } });
        if (at === 0) mark("first-chunk", { token: token?.[0] ?? null });
      }
      mark("last-chunk", { token: token?.[0] ?? null });
      return { stopReason: "end_turn" };
    }
    default:
      return {};
  }
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === undefined) return;
  if (message.id === undefined) {
    if (message.method === "session/cancel") {mark("cancel",{token:current}); cancelled.add(message.params?.sessionId); wake?.(); }
    return;
  }
  if (message.method !== "session/prompt") mark(message.method);
  handle(message).then((result) => send({ id: message.id, result }), (error) => send({ id: message.id, error: { code: -32603, message: error.message } }));
});
