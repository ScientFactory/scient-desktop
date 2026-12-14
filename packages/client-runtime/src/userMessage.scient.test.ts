import { expect, it } from "vite-plus/test";
import { resolveUserMessagePresentation } from "./userMessage.ts";

it("keeps WhatsApp delivery instructions out of the message bubble", () => {
  const text = "Explain the estimate\n\n[Scient WhatsApp routing · Route to the original group]";
  const input = { id: "wa-test", role: "user", text, creationSource: "server" } as const;
  expect(resolveUserMessagePresentation(input).text).toBe("Explain the estimate");
  expect(resolveUserMessagePresentation({ ...input, creationSource: "web" }).text).toBe(text);
  expect(resolveUserMessagePresentation({ ...input, id: "normal" }).text).toBe(text);
});
