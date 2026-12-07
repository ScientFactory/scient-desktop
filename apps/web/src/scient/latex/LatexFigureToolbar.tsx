import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import type { EnvironmentId } from "@t3tools/contracts";
import { Input } from "~/components/ui/input";
import { MenuItemLabel, MenuSeparator } from "~/components/ui/menu";
import {
  refreshProjectFiles,
  useProjectEntriesQuery,
} from "~/components/files/projectFilesQueryState";
import { DockCommandItem, DockMenu, dockButtonClass } from "../writing/dockChrome";
import { LatexReferenceLabelControl } from "./LatexReferenceLabelControl";
import { LatexLengthField } from "./LatexLengthField";
import { LatexContextMenuForm } from "./LatexContextMenuForm";
import { LatexFooterSubmenu, LatexRadioChoices } from "./LatexFooterSubmenu";
import { latexEquationReferencesKey } from "./latexEquationReferences";
import { useLatexObjectContext } from "./useLatexObjectContext";
import { useLatexActionNotice } from "./latexObjectAuthoring";
import { relativeLatexImagePath } from "./figureSource";
import { uploadLatexImage } from "./imageUpload";

function FigureWidth(props: { value: string; onChange: (width: string) => void }) {
  const gt = useGT();
  const [width, setWidth] = useState(props.value);
  const valid =
    width === "" ||
    /^(?:\d+(?:\.\d*)?|\.\d+)(?:mm|cm|in|pt|em|\\(?:linewidth|textwidth|columnwidth))$/u.test(
      width,
    );
  return (
    <LatexContextMenuForm label={gt`Figure width`}>
      <LatexLengthField
        label={gt`Width`}
        value={width}
        onChange={setWidth}
        relative
        relativeTo={["textwidth", "linewidth", "columnwidth"]}
        automatic
        size="sm"
      />
      <DockCommandItem disabled={!valid} onClick={() => props.onChange(width)}>
        <T>Apply</T>
      </DockCommandItem>
    </LatexContextMenuForm>
  );
}

export function ReplacementImages(props: {
  environmentId: EnvironmentId;
  cwd: string;
  onChoose: (path: string) => void;
  onImport?: () => void;
}) {
  const gt = useGT();
  const files = useProjectEntriesQuery(props.environmentId, props.cwd);
  const [query, setQuery] = useState("");
  const images = (files.data?.entries ?? []).filter(
    (entry) =>
      entry.kind === "file" &&
      /\.(?:png|jpe?g|pdf)$/iu.test(entry.path) &&
      !/[{}\\%#\r\n]/u.test(entry.path) &&
      entry.path.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <LatexContextMenuForm label={gt`Choose figure image`}>
        <Input
          size="compact"
          aria-label={gt`Find figure image`}
          placeholder={gt`Find image`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </LatexContextMenuForm>
      <div className="scient-latex-figure-image-choices">
        {images.map((image) => (
          <DockCommandItem
            key={image.path}
            title={image.path}
            onClick={() => props.onChoose(image.path)}
          >
            <MenuItemLabel>{image.path}</MenuItemLabel>
          </DockCommandItem>
        ))}
      </div>
      <MenuSeparator />
      {props.onImport && (
        <DockCommandItem onClick={props.onImport}>
          <T>Import image…</T>
        </DockCommandItem>
      )}
    </>
  );
}

export function LatexFigureToolbar(props: {
  editor: Editor;
  root: RefObject<HTMLElement | null>;
  selected: boolean;
  editable: boolean;
  hasCaption: boolean;
  label: string;
  draftKey: string | undefined;
  width: string;
  alignment: string;
  placement: string;
  captionPosition: string;
  workspace: {
    environmentId: EnvironmentId | null;
    cwd: string | null;
    relativePath: string | null;
  };
  onReplace: (path: string) => void;
  onAppearance: (attrs: {
    figureWidth?: string;
    figureAlignment?: string;
    figurePlacement?: string;
    figureCaptionPosition?: string;
  }) => void;
  onCaption: () => void;
  onLabel: (label: string) => void;
  onDelete: () => void;
}) {
  const gt = useGT();
  const { active, bar } = useLatexObjectContext(props.editor, props.root, props.selected);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks component liveness in a ref so async upload replies do not set state after unmount
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const report = useLatexActionNotice();
  const replace = (path: string) => {
    if (props.workspace.relativePath)
      props.onReplace(relativeLatexImagePath(props.workspace.relativePath, path));
  };
  const importImage = async (image: File) => {
    const { environmentId, cwd, relativePath } = props.workspace;
    if (!environmentId || !cwd || !relativePath || uploading) return;
    setUploading(true);
    report(null);
    await settleImageImport(
      async () => {
        const result = await uploadLatexImage(environmentId, {
          cwd,
          documentRelativePath: relativePath,
          file: image,
        });
        if (!live.current) return;
        refreshProjectFiles(environmentId, cwd);
        replace(result.relativePath);
      },
      () => {
        if (live.current) report(gt`Could not import the image. Use a PNG or JPEG under 20 MB.`);
      },
      () => {
        if (live.current) setUploading(false);
      },
    );
  };
  const host = active
    ? props.editor.view.dom
        .closest(".scient-latex-visual-workspace")
        ?.querySelector(".scient-latex-context-tools-slot")
    : null;
  if (!active || !host || !props.editor.isEditable) return null;
  const disabled = !props.editable || uploading;
  const placements = [
    { value: "", label: gt`Automatic` },
    { value: "htbp", label: gt`Prefer here` },
    { value: "t", label: gt({ context: "float placement" })`Top` },
    { value: "b", label: gt({ context: "float placement" })`Bottom` },
    { value: "p", label: gt`Separate page` },
  ];
  if (!placements.some((placement) => placement.value === props.placement))
    placements.push({
      value: props.placement,
      label: gt({ context: "custom float placement" })`Custom`,
    });
  return createPortal(
    <div
      ref={bar}
      role="toolbar"
      aria-label={gt`Figure tools`}
      data-context-name={gt({ context: "LaTeX object" })`Figure`}
      data-context-presentation="inline"
      className="scient-latex-context-toolbar"
      onPointerDown={(event) => event.stopPropagation()}
      onFocusCapture={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        ref={file}
        hidden
        type="file"
        accept="image/png,image/jpeg"
        onChange={(event) => {
          const image = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (image) void importImage(image);
        }}
      />
      <DockMenu
        label={gt`Replace figure image`}
        icon={uploading ? gt`Importing…` : gt({ context: "replace image" })`Replace`}
        commandScope="latex"
        popupClassName="w-60"
        disabled={
          disabled ||
          !props.workspace.environmentId ||
          !props.workspace.cwd ||
          !props.workspace.relativePath
        }
      >
        {props.workspace.environmentId && props.workspace.cwd && (
          <ReplacementImages
            environmentId={props.workspace.environmentId}
            cwd={props.workspace.cwd}
            onChoose={replace}
            onImport={() => file.current?.click()}
          />
        )}
      </DockMenu>
      <DockMenu
        label={gt`Figure appearance`}
        icon={gt`Appearance`}
        commandScope="latex"
        disabled={disabled}
      >
        <LatexFooterSubmenu label={gt`Width`}>
          <FigureWidth
            key={props.width}
            value={props.width}
            onChange={(figureWidth) => props.onAppearance({ figureWidth })}
          />
        </LatexFooterSubmenu>
        <LatexFooterSubmenu label={gt`Alignment`}>
          <LatexRadioChoices
            value={props.alignment}
            options={[
              { value: "left", label: gt({ context: "figure alignment" })`Left` },
              { value: "center", label: gt({ context: "figure alignment" })`Center` },
              { value: "right", label: gt({ context: "figure alignment" })`Right` },
            ]}
            onChoose={(figureAlignment) => props.onAppearance({ figureAlignment })}
          />
        </LatexFooterSubmenu>
        {props.hasCaption && (
          <LatexFooterSubmenu label={gt`Caption position`}>
            <LatexRadioChoices
              value={props.captionPosition}
              options={[
                { value: "above", label: gt({ context: "caption position" })`Above` },
                { value: "below", label: gt({ context: "caption position" })`Below` },
              ]}
              onChoose={(figureCaptionPosition) => props.onAppearance({ figureCaptionPosition })}
            />
          </LatexFooterSubmenu>
        )}
        <LatexFooterSubmenu label={gt`Placement`}>
          <LatexRadioChoices
            value={props.placement}
            options={placements}
            onChoose={(figurePlacement) => props.onAppearance({ figurePlacement })}
          />
        </LatexFooterSubmenu>
        <MenuSeparator />
        <DockCommandItem variant="destructive" onClick={props.onDelete}>
          <T>Delete figure</T>
        </DockCommandItem>
      </DockMenu>
      <button
        className={dockButtonClass()}
        type="button"
        disabled={disabled}
        aria-label={props.hasCaption ? gt`Edit figure caption` : gt`Add figure caption`}
        onClick={props.onCaption}
      >
        <T>Caption</T>
      </button>
      {props.hasCaption && (
        <LatexReferenceLabelControl
          label={gt`Figure reference label`}
          allowEmpty
          value={props.label}
          draftKey={props.draftKey}
          commitOn="blur"
          disabled={disabled}
          isAvailable={(label) =>
            !label ||
            label === props.label ||
            !latexEquationReferencesKey.getState(props.editor.state)?.labels.has(label)
          }
          onCommit={props.onLabel}
        />
      )}
    </div>,
    host,
  );
}

// Outside the component: the React Compiler does not compile try/finally.
async function settleImageImport(
  task: () => Promise<void>,
  failed: () => void,
  settled: () => void,
): Promise<void> {
  try {
    await task();
  } catch {
    failed();
  } finally {
    settled();
  }
}
