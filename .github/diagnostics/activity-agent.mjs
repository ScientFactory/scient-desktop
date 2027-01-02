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
// Words that appear in one stage only, so the page probe can tell what it is looking at.
const thought = (n) => Array.from({ length: n }, (_, i) => "pondering whether another open file could still hold that entry before the owner closes it".split(" ")[i % 15]).join(" ");
const REPLY = [`Answermark ${sentence(44)}.`, `Then ${sentence(44)}.`, `Next ${sentence(40)}.`, `Last ${sentence(32)}. ENDMARK`].join("\n\n");
/** First activity by kind. Stages play in order, the first one TTFT_MS after the prompt. */
export const TURNS = {
  text: [["text", REPLY]],
  long: [["text", "Answermark "+sentence(88)+". ENDMARK"]],
  burst: [["text", REPLY]],
  think: [["thought", `I am ${thought(78)}.`], ["text", REPLY]],
  headed: [["thought", `**Pondering the cache owner**\n\nI am ${thought(60)}.`], ["text", REPLY]],
  // A provider that reports thinking without its text, as with withheld or encrypted reasoning.
  silent: [["silent", ""], ["text", REPLY]],
  tool: [["tool", "npm run toolmark"], ["text", REPLY]],
};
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

async function handle({ method, params = {} }) {
  switch (method) {
    case "initialize":
      mark("initialize");
      return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [], agentInfo: { name: "first-answer", version: "1" } };
    case "session/new":
      mark("new");
      return { sessionId: crypto.randomUUID(), models };
    case "session/load":
    case "session/resume":
      return { models };
    case "session/prompt": {
      const text = (params.prompt ?? []).map((part) => part.text ?? "").join("\n");
      const token = /probe-([a-z]+)-(\d+)/.exec(text);
      mark("prompt", { token: token?.[0] ?? null, chars: text.length });
      const turn = TURNS[/probe-([a-z]+)-(\d+)/.exec(text)?.[1]];
      if (turn) {
        const update = (value) => send({ method: "session/update", params: { sessionId: params.sessionId, update: value } });
        await sleep(TTFT_MS);
        for (const [kind, body] of turn) {
          if (kind === "silent") {
            for (let i = 0; i < 25; i++) {
              update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "" } });
              if (i === 0) mark("first-silent", { token: token[0] });
              await sleep(GAP_MS);
            }
            continue;
          }
          if (kind === "tool") {
            const toolCallId = crypto.randomUUID();
            update({ sessionUpdate: "tool_call", toolCallId, kind: "execute", title: body, status: "in_progress", rawInput: { command: body } });
            mark("first-tool", { token: token[0] });
            await sleep(1_500);
            update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [{ type: "content", content: { type: "text", text: "ok" } }] });
            await sleep(GAP_MS);
            continue;
          }
          const words = body.match(/\S+\s*/g);
          // Replace one word per chunk while preserving punctuation and paragraph boundaries.
          if(kind==="text") for(let start=0;start<words.length;start+=WORDS){
            const index=Math.min(start+WORDS-1,words.length-2);
            if(index>=start) words[index]=words[index].replace(/[a-z]+/i,'p'+String(start/WORDS).padStart(3,'0'));
          }
          for (let at = 0; at < words.length; at += WORDS) {
            update({ sessionUpdate: kind === "thought" ? "agent_thought_chunk" : "agent_message_chunk", content: { type: "text", text: words.slice(at, at + WORDS).join("") } });
            if(kind==='text') mark('chunk-'+(at/WORDS),{token: token[0]});
            if (at === 0) mark(`first-${kind}`, { token: token[0] });
            if (at + WORDS >= words.length) mark(`last-${kind}`, { token: token[0] });
            await sleep(token[1]==="long"?150:token[1]==="burst"&&at===15?1060:GAP_MS);
          }
        }
        return { stopReason: "end_turn" };
      }
      const words = (ANSWERS[token?.[1]] ?? ANSWERS.short).match(/\S+\s*/g);
      await sleep(TTFT_MS);
      for (let at = 0; at < words.length; at += WORDS) {
        if (at > 0) await sleep(GAP_MS);
        if (cancelled.has(params.sessionId)) return { stopReason: "cancelled" };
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
    if (message.method === "session/cancel") cancelled.add(message.params?.sessionId);
    return;
  }
  if (message.method !== "session/prompt") mark(message.method);
  handle(message).then((result) => send({ id: message.id, result }), (error) => send({ id: message.id, error: { code: -32603, message: error.message } }));
});
