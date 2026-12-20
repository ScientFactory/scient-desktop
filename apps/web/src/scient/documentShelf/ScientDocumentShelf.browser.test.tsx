import JSZip from "jszip";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";
import {
  ScientDocumentShelf,
  ShelfItem,
  ShelfParked,
  useChangesWhileShown,
  useShelfPlace,
} from "./ScientDocumentShelf";

// regression: reloading one file remounted the hidden view of another when it showed again.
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
  return <p>{path}</p>;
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
    expect(log).toEqual(["mount", "show"]);

    await screen.rerender(panel(true, reader));
    expect([...log]).toEqual(["mount", "show", "hide"]);
    expect(view.closest("[inert]")).not.toBeNull();
    await expect.element(screen.getByText("report.docx")).not.toBeVisible();

    await screen.rerender(panel(false, reader));
    expect(log.slice(2)).toEqual(["hide", "show"]);
    expect(screen.getByText("report.docx").element()).toBe(view);
  });

  it("lets go of a document its reader does not keep, and opens it afresh on return", async () => {
    // A password-protected Office document never lends itself to the shelf (OpenXmlOfficeViewer).
    const log: string[] = [];
    const reader = (
      <ShelfItem shelfKey="locked.docx">
        <Reader path="locked.docx" keeps={false} log={log} />
      </ShelfItem>
    );
    await using screen = await render(panel(false, reader));
    await screen.rerender(panel(true, reader));
    await expect.element(screen.getByText("locked.docx")).not.toBeInTheDocument();
    expect(log.slice(2)).toEqual(["hide", "unmount"]);

    await screen.rerender(panel(false, reader));
    await expect.element(screen.getByText("locked.docx")).toBeVisible();
    expect(log.slice(4)).toEqual(["mount", "show"]);
  });

  it("leaves what it shows outside a shelf item mounted, as the panel keeps it", async () => {
    await using screen = await render(panel(false, <p>attachment</p>));
    const view = screen.getByText("attachment").element();
    await screen.rerender(panel(true, <p>attachment</p>));
    expect(view.isConnected).toBe(true);
    await screen.rerender(panel(false, <p>attachment</p>));
    expect(screen.getByText("attachment").element()).toBe(view);
  });
});

/** A one-paragraph Word document reading "Kept report". */
async function wordFile(name: string) {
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
  return new File([blob], name, { type: "application/octet-stream" });
}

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
    const file = await wordFile("kept.docx");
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

// An uploaded attachment's preview is the panel body itself, not a shelf item (FilePreviewPanel):
// the right panel keeps its Office viewer mounted behind another tab, as upstream does.
it("keeps an attachment's Office viewer, and its place, behind another tab", async () => {
  const file = await wordFile("attached.docx");
  const attached = (parked: boolean) => (
    <div style={{ position: "relative", width: 480, height: 600, display: "flex" }}>
      <ShelfParked parked={parked}>
        <ScientDocumentShelf className="flex min-w-0 flex-1 flex-col">
          <AttachmentFilePreview
            name={file.name}
            mimeType="application/octet-stream"
            file={file}
            sizeBytes={file.size}
          />
        </ScientDocumentShelf>
      </ShelfParked>
    </div>
  );
  await using screen = await render(attached(false));
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Kept report"), {
    timeout: 30_000,
  });
  const view = screen.getByText("Kept report").element();

  await screen.rerender(attached(true));
  expect(view.isConnected).toBe(true);

  await screen.rerender(attached(false));
  await expect.element(screen.getByText("Kept report")).toBeVisible();
  expect(screen.getByText("Kept report").element()).toBe(view);
});
