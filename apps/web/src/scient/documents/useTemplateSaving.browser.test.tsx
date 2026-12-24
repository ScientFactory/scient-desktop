import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  files: new Map<string, ProjectReadFileResult>(),
  templates: [] as const,
  save: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand:
    () =>
    async ({ input }: { input: { relativePath: string } }) => ({
      _tag: "Success",
      value: mocks.files.get(input.relativePath)!,
    }),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownPersistenceRegistry", () => ({
  markdownPersistenceRegistry: { flushTarget: async () => true },
}));
vi.mock("./templatePreviews", () => ({ captureVisualPage: async () => null }));
vi.mock("./userTemplates", () => ({
  userTemplates: {
    subscribe: () => () => undefined,
    list: () => mocks.templates,
    save: mocks.save,
  },
}));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("~/scient/writing/dockChrome", () => ({
  DockCommandItem: ({ onClick, children }: ComponentProps<"button">) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));

import { useTemplateSaving } from "./useTemplateSaving";

const revisionOf = (bytes: Uint8Array) => `sha256:${bytesToHex(sha256(bytes))}`;

function Host() {
  const lease = {
    getSnapshot: () => ({ draftSource: "\\title{Paper}\n\\input{part}\n" }),
  } as unknown as Parameters<typeof useTemplateSaving>[0]["lease"];
  const { menuItems, dialog } = useTemplateSaving({
    environmentId: EnvironmentId.make("environment"),
    cwd: "/workspace",
    relativePath: "main.tex",
    lease,
  });
  return (
    <>
      {menuItems}
      {dialog}
    </>
  );
}

// regression: Save as template took a Latin-1 chapter as decoded text, and a new document wrote
// it back as UTF-8.
describe("Save as template", () => {
  it("refuses an included file that would not write back as the same bytes", async () => {
    // "Café\n" in Latin-1, as Files shows it: decoded, read-only, its revision the raw bytes.
    const latin1 = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0a]);
    mocks.files.set("part.tex", {
      relativePath: "part.tex",
      contents: "Café\n",
      byteLength: latin1.byteLength,
      truncated: false,
      revision: revisionOf(latin1),
      readOnly: true,
    });
    await using screen = await render(<Host />);

    await screen.getByRole("button", { name: "Save as template…" }).click();
    const saveButton = page.getByRole("button", { name: "Save", exact: true });
    await expect.element(saveButton).toBeVisible();
    // The dialog's backdrop sits over its own buttons while it opens.
    (saveButton.element() as HTMLButtonElement).click();

    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "part.tex could not be read whole." }),
      ),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
