import { expect, it } from "vite-plus/test";

import { type Acted, Hands } from "./hands.ts";

it("says what came of a command once the engine knows, and yes only when the engine does", async () => {
  const answers = [
    Promise.resolve({ ok: true }),
    Promise.resolve({ ok: false, code: "unsupported" }),
    Promise.reject(new Error("SECRET")),
  ];
  const editor = {
    exec: ({ type }: { readonly type: string }) => (type === "odd" ? undefined : { ok: true }),
    executeImageCommand: (_: { readonly type: string }) => answers.shift()!,
  };
  const acted: Acted[] = [];
  const target = new EventTarget();
  const options = {
    editor,
    root: Object.assign(new EventTarget(), { ownerDocument: { defaultView: target } }),
    turn: { number: null },
    isOpen: () => false,
    onAct: (one: Acted) => acted.push(one),
  };
  const hands = new Hands(options as unknown as ConstructorParameters<typeof Hands>[0]);
  const insert = () => editor.executeImageCommand({ type: "insertImage" });
  const [, , broken] = [insert(), insert(), insert()];
  // The caller gets its own answer, whatever is reported of it.
  await expect(broken).rejects.toThrow();
  editor.exec({ type: "odd" });
  editor.exec({ type: "toggleMark" });
  await Promise.resolve();
  expect(acted.toSorted((a, b) => a.type.localeCompare(b.type))).toEqual([
    { type: "insertImage", isDone: true },
    { type: "insertImage", isDone: false, code: "unsupported" },
    { type: "insertImage", isDone: false },
    { type: "odd", isDone: false },
    { type: "toggleMark", isDone: true },
  ]);
  expect(hands).toBeDefined();
});
