import { T, useGT, plural, part } from "gt-react";
import { useContext, useState } from "react";
import type { NodeViewProps } from "@tiptap/react";
import { Input } from "~/components/ui/input";
import { MenuCheckboxItem, MenuRadioGroup, MenuSeparator } from "~/components/ui/menu";
import {
  DockCommandItem,
  DockCommandRadioItem,
  DockMenu,
  dockButtonClass,
} from "../writing/dockChrome";
import {
  LatexAuthoringContext,
  editLatexObjectSource,
  useLatexActionNotice,
} from "./latexObjectAuthoring";
import { setLatexEnvironmentOption } from "./latexObjectProperties";
import {
  latexLiteralBlock,
  latexListingDefaults,
  type LatexListingPresentation,
} from "./latexLiteral";
import { LatexContextMenuForm } from "./LatexContextMenuForm";
import { LatexFooterSubmenu, LatexRadioChoices } from "./LatexFooterSubmenu";
import { LatexReferenceLabelControl } from "./LatexReferenceLabelControl";
import { latexLabelInventory } from "./latexLabelAuthoring";

function CodeLanguage(props: { value: string; onChange: (value: string) => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const choices = ["", "Python", "C", "C++", "Java", "Matlab", "R", "SQL", "[LaTeX]TeX"];
  if (!choices.includes(props.value)) choices.push(props.value);
  const languages = choices.map((value) => ({
    value,
    label: value === "[LaTeX]TeX" ? "LaTeX" : value || gt`Plain text`,
  }));
  return (
    <>
      <LatexContextMenuForm label={gt`Find code language`}>
        <Input
          size="compact"
          type="search"
          aria-label={gt`Find code language`}
          placeholder={gt`Search languages`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </LatexContextMenuForm>
      <MenuRadioGroup value={props.value}>
        {languages
          .filter(({ label, value }) =>
            `${label} ${value}`.toLowerCase().includes(query.trim().toLowerCase()),
          )
          .map(({ value, label }) => (
            <DockCommandRadioItem
              key={value}
              value={value}
              size="compact"
              onClick={() => props.onChange(value)}
            >
              <div className="truncate">{label}</div>
            </DockCommandRadioItem>
          ))}
      </MenuRadioGroup>
    </>
  );
}

function CodeFirstNumber(props: { value: number; onChange: (value: string) => void }) {
  const gt = useGT();
  const [draft, setDraft] = useState(String(props.value));
  const valid = /^\d+$/u.test(draft) && Number(draft) <= 100000;
  return (
    <LatexContextMenuForm label={gt`First line number`}>
      <Input
        size="compact"
        type="number"
        aria-label={gt`First line number`}
        min={0}
        max={100000}
        value={draft}
        aria-invalid={!valid}
        onChange={(event) => setDraft(event.target.value)}
      />
      <DockCommandItem disabled={!valid} onClick={() => props.onChange(draft)}>
        <T>Apply</T>
      </DockCommandItem>
    </LatexContextMenuForm>
  );
}

/** Code edits on paper; language, appearance and reference keys use the shared footer. */
export function LatexCodeControls({
  node,
  editor,
  getPos,
  updateAttributes,
  editable,
  draftKey,
  onCaption,
}: Pick<NodeViewProps, "node" | "editor" | "getPos" | "updateAttributes"> & {
  editable: boolean;
  draftKey?: string | undefined;
  onCaption: () => void;
}) {
  const gt = useGT();
  const context = useContext(LatexAuthoringContext);
  const report = useLatexActionNotice();
  const inventory = latexLabelInventory(context.source);
  const settings = node.attrs.sourceMeta?.listingPresentation as LatexListingPresentation;
  const option = (changes: Record<string, string | null>) => {
    if (!editable || !editor.isEditable || !context.prepare()) return;
    report(
      editLatexObjectSource(editor, getPos(), context.source, (source) => {
        let next = source;
        for (const [name, value] of Object.entries(changes)) {
          const changed = setLatexEnvironmentOption(next, "lstlisting", name, value);
          if ("error" in changed) return changed;
          next = changed.source;
        }
        return { source: next };
      }),
    );
  };
  const fontSize = (size: string) => {
    const at = getPos();
    const current = typeof at === "number" ? editor.state.doc.nodeAt(at) : null;
    const style =
      latexLiteralBlock(String(current?.attrs.raw ?? ""))?.options.get("basicstyle")?.value ??
      latexListingDefaults(context.source)?.get("basicstyle") ??
      "";
    const next = style.replace(
      /\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large)\b\s*/gu,
      "",
    );
    option({ basicstyle: `{${next}${size === "inherit" ? "" : `\\${size}`}}` });
  };
  const sizes = [
    { value: "inherit", label: gt({ context: "font size: document default" })`Document` },
    { value: "tiny", label: gt({ context: "font size" })`Tiny` },
    { value: "scriptsize", label: gt({ context: "font size" })`Script` },
    { value: "footnotesize", label: gt({ context: "font size" })`Footnote` },
    { value: "small", label: gt({ context: "font size" })`Small` },
    { value: "normalsize", label: gt({ context: "font size" })`Normal` },
    { value: "large", label: gt({ context: "font size" })`Large` },
    { value: "Large", label: gt({ context: "font size" })`Larger` },
  ];
  const tabs = [2, 4, 8];
  if (!tabs.includes(settings.tabSize)) tabs.push(settings.tabSize);
  const intervals = [1, 2, 5, 10];
  if (!intervals.includes(settings.step)) intervals.push(settings.step);
  const label = String(node.attrs.label ?? "");
  const captioned = node.attrs.caption !== null;
  const numbered = settings.numbers !== "none" && settings.step > 0;
  return (
    <>
      <DockMenu
        label={gt`Code language`}
        icon={gt({ context: "code language" })`Language`}
        commandScope="latex"
        disabled={!editable}
        chevron
      >
        <CodeLanguage
          value={settings.language}
          onChange={(language) => option({ language: `{${language}}` })}
        />
      </DockMenu>
      <DockMenu
        label={gt`Code appearance`}
        icon={gt`Appearance`}
        commandScope="latex"
        disabled={!editable}
      >
        <LatexFooterSubmenu label={gt({ context: "code frame" })`Frame`}>
          <LatexRadioChoices
            value={settings.frame}
            options={[
              { value: "none", label: gt({ context: "code frame" })`None` },
              { value: "single", label: gt`Full frame` },
              { value: "lines", label: gt`Top and bottom` },
              { value: "topline", label: gt({ context: "code frame" })`Top` },
              { value: "bottomline", label: gt({ context: "code frame" })`Bottom` },
            ]}
            onChoose={(frame) => option({ frame })}
          />
        </LatexFooterSubmenu>
        <MenuCheckboxItem
          variant="switch"
          checked={settings.breakLines}
          closeOnClick={false}
          onCheckedChange={(checked) => option({ breaklines: String(checked) })}
        >
          <T>Wrap long lines</T>
        </MenuCheckboxItem>
        <LatexFooterSubmenu label={gt`Font size`}>
          <LatexRadioChoices value={settings.basic.size} options={sizes} onChoose={fontSize} />
        </LatexFooterSubmenu>
        <LatexFooterSubmenu label={gt`Tab width`}>
          <LatexRadioChoices
            value={String(settings.tabSize)}
            options={tabs.map((value) => ({ value: String(value), label: <>{value} spaces</> }))}
            onChoose={(tabsize) => option({ tabsize })}
          />
        </LatexFooterSubmenu>
        <LatexFooterSubmenu label={gt`Line numbers`}>
          <MenuCheckboxItem
            variant="switch"
            checked={numbered}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              option({
                numbers: checked ? (settings.numbers === "right" ? "right" : "left") : "none",
                ...(checked && settings.step === 0 ? { stepnumber: "1" } : {}),
              })
            }
          >
            <T>Line numbers</T>
          </MenuCheckboxItem>
          <MenuSeparator />
          <LatexFooterSubmenu
            label={gt({ context: "line number position" })`Position`}
            disabled={!numbered}
          >
            <LatexRadioChoices
              value={settings.numbers}
              options={[
                { value: "left", label: gt({ context: "line number position" })`Left` },
                { value: "right", label: gt({ context: "line number position" })`Right` },
              ]}
              onChoose={(numbers) => option({ numbers })}
            />
          </LatexFooterSubmenu>
          <LatexFooterSubmenu label={gt`First number`} disabled={!numbered}>
            <CodeFirstNumber
              key={settings.firstNumber}
              value={settings.firstNumber}
              onChange={(value) => option({ firstnumber: value })}
            />
          </LatexFooterSubmenu>
          <LatexFooterSubmenu label={gt`Number every`} disabled={!numbered}>
            <LatexRadioChoices
              value={String(settings.step)}
              options={intervals.map((value) => ({
                value: String(value),
                label:
                  value === 1
                    ? gt`Every line`
                    : gt`${plural({ count: value }, { one: part`Every ${{ count: value }} line`, other: part`Every ${{ count: value }} lines` })}`,
              }))}
              onChoose={(stepnumber) => option({ stepnumber })}
            />
          </LatexFooterSubmenu>
        </LatexFooterSubmenu>
        <LatexFooterSubmenu label={gt`Caption position`}>
          <LatexRadioChoices
            value={settings.captionPosition}
            options={[
              { value: "t", label: gt({ context: "caption position" })`Above` },
              { value: "b", label: gt({ context: "caption position" })`Below` },
            ]}
            onChoose={(captionpos) => option({ captionpos })}
          />
        </LatexFooterSubmenu>
      </DockMenu>
      <button
        className={dockButtonClass()}
        type="button"
        disabled={!editable}
        aria-label={captioned ? gt`Edit code caption` : gt`Add code caption`}
        onClick={onCaption}
      >
        <T>Caption</T>
      </button>
      {captioned && (
        <LatexReferenceLabelControl
          label={gt`Code reference label`}
          value={label}
          allowEmpty
          draftKey={draftKey}
          commitOn="blur"
          disabled={!editable}
          isAvailable={(value) =>
            !value || value === label || !inventory.targets.some((target) => target.key === value)
          }
          onCommit={(value, fieldId) => {
            if (value === label || !editable) return;
            if (value && label && context.renameLabel) context.renameLabel(label, value, fieldId);
            else if (context.prepare()) updateAttributes({ label: value || null });
          }}
        />
      )}
    </>
  );
}
