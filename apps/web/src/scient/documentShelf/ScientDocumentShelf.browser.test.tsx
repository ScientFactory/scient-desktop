import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";

describe("useChangesWhileShown", () => {
  function Probe(props: { readonly file: string; readonly reloads: number }) {
    return <p>{`${props.file}:${useChangesWhileShown(props.file, String(props.reloads))}`}</p>;
  }

  it("counts a reload only for the file shown when it was asked", async () => {
    await using screen = await render(<Probe file="a" reloads={0} />);
    await screen.rerender(<Probe file="b" reloads={0} />);
    await screen.rerender(<Probe file="b" reloads={1} />);
    expect(screen.container.textContent).toBe("b:1");
    await screen.rerender(<Probe file="a" reloads={1} />);
    expect(screen.container.textContent).toBe("a:0");
  });
});

import {
  ScientDocumentShelf,
  ShelfItem,
  ShelfParked,
  useShelfPlace,
  useChangesWhileShown,
} from "./ScientDocumentShelf";
import JSZip from "jszip";

/** A document view whose reader answers the shelf as `keeps` says, recording what it is told. */
function Reader(props: { readonly path: string; readonly keeps: boolean; readonly log: string[] }) {
  const place = useShelfPlace();
  const { path, keeps, log } = props;
  useEffect(() => {
    log.push("mount");
    const unkeep = place?.keep({
      hide: () => {
        log.push("hide");
        return keeps;
      },
      show: () => void log.push("show"),
    });
    return () => {
      unkeep?.();
      log.push("unmount");
    };
  }, [place, keeps, log]);
  // Word's colour icons opt back into visibility inside a hidden button.
  return <p style={{ visibility: "visible" }}>{path}</p>;
}

// The right panel keeps a file panel mounted, inert, behind another tab (a terminal, a diff).
// Its shelf then parks: the document must go through the shelf's keep and eviction policy rather
// than stay a live viewer outside the document cache's budget.
describe("a shelf parked behind another tab", () => {
  const panel = (parked: boolean, children: ReactNode) => (
    <ShelfParked parked={parked}>
      <ScientDocumentShelf>{children}</ScientDocumentShelf>
    </ShelfParked>
  );

  it("hides a document its reader keeps, and shows the same view again", async () => {
    const log: string[] = [];
    const reader = (
      <ShelfItem shelfKey="report.docx">
        <Reader path="report.docx" keeps log={log} />
      </ShelfItem>
    );
    await using screen = await render(panel(false, reader));
    const view = screen.getByText("report.docx").element();
    const painted = () => view.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    expect(painted()).toBe(true);
    expect(log).toEqual(["mount", "show"]);

    await screen.rerender(panel(true, reader));
    expect([...log]).toEqual(["mount", "show", "hide"]);
    expect(view.closest("[inert]")).not.toBeNull();
    expect(painted()).toBe(false);

    await screen.rerender(panel(false, reader));
    expect(log.slice(2)).toEqual(["hide", "show"]);
    expect(screen.getByText("report.docx").element()).toBe(view);
    expect(painted()).toBe(true);
  });

  it("unmounts what it shows outside the shelf, such as an attachment preview", async () => {
    await using screen = await render(panel(false, <p>attachment</p>));
    await screen.rerender(panel(true, <p>attachment</p>));
    await expect.element(screen.getByText("attachment")).not.toBeInTheDocument();
    await screen.rerender(panel(false, <p>attachment</p>));
    await expect.element(screen.getByText("attachment")).toBeVisible();
  });
});

// The Office viewer's own answers: an opened document parks in the document cache; a
// password-protected one is never kept, so its unlocked content does not outlive the panel.
describe("an Office document in a parked shelf", () => {
  const shelved = (parked: boolean, file: File) => (
    <div style={{ position: "relative", width: 480, height: 600, display: "flex" }}>
      <ShelfParked parked={parked}>
        <ScientDocumentShelf className="flex min-w-0 flex-1 flex-col">
          <ShelfItem shelfKey={file.name}>
            {/* As the panel names a workspace file and revision, so the cache may keep it. */}
            <DocumentIdentityContext value={`${file.name}@1`}>
              <AttachmentFilePreview
                name={file.name}
                mimeType="application/octet-stream"
                file={file}
                sizeBytes={file.size}
              />
            </DocumentIdentityContext>
          </ShelfItem>
        </ScientDocumentShelf>
      </ShelfParked>
    </div>
  );

  it("keeps an opened document drawn while parked and shows it again without reopening", async () => {
    const archive = new JSZip();
    archive.file(
      "word/document.xml",
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Kept report</w:t></w:r></w:p></w:body></w:document>',
    );
    archive.file(
      "_rels/.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    archive.file("[Content_Types].xml", "<Types></Types>");
    const blob = await archive.generateAsync({ type: "blob" });
    const file = new File([blob], "kept.docx", { type: "application/octet-stream" });
    await using screen = await render(shelved(false, file));
    // The first Office preview loads the lazy viewer chain and the Word engine.
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Kept report"), {
      timeout: 30_000,
    });
    const view = screen.getByText("Kept report").element();

    await screen.rerender(shelved(true, file));
    expect(view.isConnected).toBe(true);
    expect(view.closest("[inert]")).not.toBeNull();

    await screen.rerender(shelved(false, file));
    await expect.element(screen.getByText("Kept report")).toBeVisible();
    expect(screen.getByText("Kept report").element()).toBe(view);
  });

  it("does not keep a password-protected document once parked", async () => {
    const blob = await fetch(
      new URL("../../../test/fixtures/file-passwords/locked.docx", import.meta.url),
    ).then((response) => response.blob());
    const file = new File([blob], "locked.docx", { type: "application/octet-stream" });
    await using screen = await render(shelved(false, file));
    await screen.getByLabelText("File password").fill("open me");
    await screen.getByRole("button", { name: "Unlock" }).click();
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Unlocked Word"), {
      timeout: 30_000,
    });

    await screen.rerender(shelved(true, file));
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Unlocked Word"));

    await screen.rerender(shelved(false, file));
    await expect.element(screen.getByLabelText("File password")).toBeVisible();
  });
});

it("asks each document's own reader when it is left and shown again", async () => {
  const logs = { a: [] as string[], b: [] as string[], c: [] as string[] };
  const view = (path: keyof typeof logs) => (
    <ScientDocumentShelf>
      <ShelfItem shelfKey={path}>
        <Reader path={path} keeps log={logs[path]} />
      </ShelfItem>
    </ScientDocumentShelf>
  );
  await using screen = await render(view("a"));
  for (const path of ["b", "c", "a"] as const) {
    await screen.rerender(view(path));
    await vi.waitFor(() => expect(logs[path].at(-1)).toMatch(/mount|show/u));
  }
  expect(logs).toEqual({
    a: ["mount", "show", "hide", "show"],
    b: ["mount", "show", "hide"],
    c: ["mount", "show", "hide"],
  });
});
