// oxlint-disable effecttsgo/node-builtin-import -- The scenario stages a local ACP executable.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import { SCENARIO_STATE_DIR } from "./start-app.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const REPLY = "The second screenshot fixes the layout.";

/** A one-colour PNG. Each picture has its own width, so the page tells them apart. */
const png = (width: number, rgb: readonly [number, number, number]) => {
  const height = 180;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(NodeZlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(rgb))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
};
const FIRST = { width: 320, data: png(320, [37, 99, 235]) };
const SECOND = { width: 330, data: png(330, [234, 88, 12]) };
const PLOT = { width: 340, data: png(340, [22, 163, 74]) };

// Like an agent checking its work: it looks at a screenshot, takes it again under the same name
// and looks again, then answers with a plot. The second screenshot waits for the test's signal,
// so the first look is on the page before its file is overwritten.
const acp = (project: string, signal: string) => `
import { existsSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { basename, dirname } from "node:path";

const sessionId = "chat-images";
const shot = ${JSON.stringify(NodePath.join(project, "shot.png"))};
const signal = ${JSON.stringify(signal)};
const signalled = () =>
  new Promise((resolve) => {
    const watcher = watch(dirname(signal), (_event, name) => {
      if (name !== basename(signal)) return;
      watcher.close();
      resolve();
    });
    if (existsSync(signal)) {
      watcher.close();
      resolve();
    }
  });
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const update = (value) => send({ method: "session/update", params: { sessionId, update: value } });
const look = (toolCallId, data) => {
  writeFileSync(shot, Buffer.from(data, "base64"));
  update({ sessionUpdate: "tool_call", toolCallId, kind: "read", title: "Read", status: "in_progress", rawInput: { path: shot } });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "Read image" } }],
  });
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    look("first", ${JSON.stringify(FIRST.data)});
    await signalled();
    look("second", ${JSON.stringify(SECOND.data)});
    writeFileSync(${JSON.stringify(NodePath.join(project, "plot.png"))}, Buffer.from(${JSON.stringify(PLOT.data)}, "base64"));
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: ${JSON.stringify(`${REPLY}\n\n![Plot](plot.png)`)} } });
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
`;

test(
  "Images an agent looked at or answered with stay in the chat after their files are overwritten and deleted",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("demo");
    const script = NodePath.join(project, "chat-images-acp.mjs");
    const settingsPath = NodePath.join(T3_HOME, SCENARIO_STATE_DIR, "settings.json");
    const originalSettings = await NodeFSP.readFile(settingsPath, "utf8");
    const settings = JSON.parse(originalSettings);
    const signals = await NodeFSP.mkdtemp(NodePath.join(T3_HOME, "chat-images-"));
    const signal = NodePath.join(signals, "look-again");
    await NodeFSP.writeFile(script, acp(project, signal));
    settings.providerInstances["chat-images-agent"] = {
      driver: "acpRegistry",
      displayName: "Chat images agent",
      enabled: true,
      config: { source: "local", commandPath: process.execPath, commandArgs: [script] },
    };
    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
      // The settings watcher registers the agent asynchronously; start once the server lists it.
      await runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
          yield* client.subscribeServerConfig({}).pipe(
            Stream.filter((event) =>
              (event.type === "snapshot"
                ? event.config.providers
                : event.type === "providerStatuses"
                  ? event.payload.providers
                  : []
              ).some((provider) => provider.instanceId === "chat-images-agent"),
            ),
            Stream.runHead,
          );
        }).pipe(Effect.scoped),
      );
      const { cli } = makeState(T3_HOME);
      const started = await runPromise(
        cli([
          "thread",
          "start",
          project,
          "Fix the layout and check it",
          "--title",
          "Chat images",
          "--provider",
          "chat-images-agent",
          "--model",
          "default",
          "--json",
        ]),
      );
      const { threadId } = JSON.parse(started.stdout) as { threadId: string };

      await t3.open({ threadId });
      await screen.getByRole("button", "Preview shot.png").first().waitFor({ timeout: 60_000 });
      await NodeFSP.writeFile(signal, "");
      await screen.getByText(REPLY, { exact: true }).waitFor({ timeout: 30_000 });
      await screen.getByRole("button", "Worked for", { exact: false }).waitFor();

      // Cleaning up, as agents do with their screenshots.
      await NodeFSP.rm(NodePath.join(project, "shot.png"));
      await NodeFSP.rm(NodePath.join(project, "plot.png"));

      await t3.open("/settings/appearance");
      await t3.open({ threadId });
      await screen.getByText(REPLY, { exact: true }).waitFor({ timeout: 30_000 });
      await screen.getByRole("button", "Worked for", { exact: false }).tap();
      await browser.locator("[data-image-gallery]").first().waitFor({ timeout: 10_000 });
      // Every image settles: shown, or reported missing.
      await browser.evaluate(async () => {
        const settled = () =>
          document.querySelector('[role="status"][aria-label="Loading image"]') === null &&
          [...document.images].every((image) => image.complete);
        while (!settled()) await new Promise((resolve) => requestAnimationFrame(resolve));
        return null;
      });
      await app.screenshot("files-deleted");
      await browser.emulateMedia({ colorScheme: "dark" });
      await app.screenshot("files-deleted-dark");
      const shownWidths = await browser.evaluate(
        (widths) => {
          const shown = [...document.images].map((image) => image.naturalWidth);
          return shown.filter((width) => widths.includes(width));
        },
        [FIRST.width, SECOND.width, PLOT.width],
      );
      expect(shownWidths).toEqual([FIRST.width, SECOND.width, PLOT.width]);
    } finally {
      await NodeFSP.writeFile(settingsPath, originalSettings);
    }
  },
);
