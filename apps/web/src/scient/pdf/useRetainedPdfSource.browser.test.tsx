import { render } from "../../../test/render";
import { useLayoutEffect } from "react";

import { expect, it } from "vite-plus/test";
import {
  ArtifactAuthority,
  LogicalDocumentKey,
  type PdfSourceDescriptor,
  type PdfSourceResolution,
} from "@scientfactory/document-artifacts";
import { useRetainedPdfSource } from "./useRetainedPdfSource";

const source: PdfSourceDescriptor = {
  _tag: "workspace-pdf",
  authority: ArtifactAuthority.make("env"),
  logicalDocumentKey: LogicalDocumentKey.make("doc"),
  workspaceRoot: "/workspace",
  relativePath: "main.pdf",
  title: "Main",
  fileName: "main.pdf",
  capabilities: { canSaveCopy: true, canRevealSource: false },
};
const refresh = () => {};
const success = (url: string): Extract<PdfSourceResolution, { readonly _tag: "Success" }> => ({
  _tag: "Success",
  url,
  expiresAt: 99999999,
  refresh,
});

it("retains the reader through asset loading/failure, replaces it on success, and never leaks across documents", async () => {
  let displayed: ReturnType<typeof useRetainedPdfSource> = null;
  function Probe({ identity, asset }: { identity: string; asset: PdfSourceResolution }) {
    const retained = useRetainedPdfSource(identity, source, asset);
    useLayoutEffect(() => {
      displayed = retained;
    });
    return retained ? <textarea defaultValue="active input" /> : null;
  }
  // Identity and resolution are inputs to the hook, independent of routing.
  await using screen = await render(<Probe identity="env/doc" asset={success("pdf-one")} />, {
    router: false,
  });
  const mount = screen.container;
  const update = (identity: string, asset: PdfSourceResolution) =>
    screen.rerender(<Probe identity={identity} asset={asset} />);
  const input = mount.querySelector("textarea");
  expect(input).not.toBeNull();
  await update("env/doc", { ...success("unsettled-pdf"), waiting: true });
  expect(mount.querySelector("textarea")).toBe(input);
  expect(displayed).toMatchObject({ asset: { url: "pdf-one" } });
  await update("env/doc", { _tag: "Loading", refresh });
  expect(mount.querySelector("textarea")).toBe(input);
  expect(displayed).toMatchObject({ asset: { url: "pdf-one" } });
  await update("env/doc", { _tag: "Failure", refresh });
  expect(mount.querySelector("textarea")).toBe(input);
  await update("env/doc", success("pdf-two"));
  expect(mount.querySelector("textarea")).toBe(input);
  expect(displayed).toMatchObject({ asset: { url: "pdf-two" } });
  await update("another-env/doc", { _tag: "Loading", refresh });
  expect(displayed).toBeNull();
  expect(mount.querySelector("textarea")).toBeNull();
  await update("another-env/doc", { ...success("unsettled-pdf"), waiting: true });
  expect(displayed).toBeNull();
  expect(mount.querySelector("textarea")).toBeNull();
});
