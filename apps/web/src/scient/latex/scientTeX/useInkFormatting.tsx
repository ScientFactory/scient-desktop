import { useState, type ReactNode } from "react";
import { T, useGT, useMessages } from "gt-react";
import { Heading1, Heading2, Heading3, Heading4, Heading5, Heading6 } from "lucide-react";
import {
  type InkAction,
  type InkCommand,
  type InkStyle,
  type InkViewState,
} from "@scientfactory/ink";
import { MenuCheckboxItem, MenuRadioGroup, MenuSeparator } from "~/components/ui/menu";
import { FontControls } from "../../writing/FontControls";
import { TextMenu } from "../../writing/TextMenu";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { WRITING_COMMAND_LABELS, type WritingCommandId } from "../../writing/commandNames";
import {
  DockCommandCheckboxItem,
  DockCommandItem,
  DockCommandRadioItem,
  DockDivider,
  DockMenu,
  MenuRow,
} from "../../writing/dockChrome";
import { commandShortcut, menuShortcut } from "../../keyboard/presentation";
import { latexFontAvailable } from "../latexFontInfo";
import type { useInkPaper } from "./useInkPaper";

export interface InkToolActions {
  inkState: InkViewState;
  readOnly: boolean;
  hasAction: (action: InkAction) => boolean;
  runAction: (action: InkAction) => boolean;
  runInkCommand: (command: InkCommand, failureMessage?: string) => boolean;
}

export function useInkFormatting(
  { inkState, readOnly, hasAction, runAction, runInkCommand }: InkToolActions,
  { fontEngine, headingStyles }: ReturnType<typeof useInkPaper>,
) {
  const gt = useGT();
  const messages = useMessages();
  const [newHeadingNumbered, setNewHeadingNumbered] = useState(true);
  const [paint, setPaint] = useState<readonly ("bold" | "italic")[] | null>(null);
  const mathActive = inkState.math;
  const formattingAvailable = !readOnly && !inkState.listing && !inkState.table;
  const headingNumbered = inkState.heading?.numbered ?? newHeadingNumbered;
  const headingIcons = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];
  const headingIcon = (level: number) => {
    const Icon =
      headingIcons[headingStyles.findIndex((style) => style.level === level)] ?? Heading1;
    return <Icon className="size-4" />;
  };

  const formatActions: readonly {
    id: string;
    label: string;
    icon: ReactNode;
    action: () => void;
    active: boolean;
    disabled: boolean;
  }[] = (
    [
      ["latex.bold", "bold", "bold"],
      ["latex.italic", "italic", "italic"],
      ["latex.underline", "underline", "underline"],
      ["latex.strike", "strikethrough", "strike"],
      ["latex.inlineCode", "inlineCode", "code"],
    ] as const
  ).map(([id, command, inkAction]) => ({
    id,
    label:
      id === "latex.inlineCode" && mathActive
        ? gt`Monospace`
        : messages(WRITING_COMMAND_LABELS[command as WritingCommandId]),
    icon: <WritingCommandIcon command={command as WritingCommandId} />,
    action: () => {
      if (inkAction) runAction(inkAction);
    },
    active: inkAction !== null && inkState.styles.includes(inkAction as InkStyle),
    disabled: !formattingAvailable || inkAction === null || !hasAction(inkAction),
  }));

  const currentStyleValue =
    inkState.callout === "quotation"
      ? "quotation"
      : inkState.callout === "quote"
        ? "quote"
        : inkState.heading
          ? String(inkState.heading.level)
          : "paragraph";
  const writingTextContents = {
    paragraphStyle: (
      <>
        <MenuRadioGroup value={currentStyleValue}>
          <DockCommandRadioItem
            value="paragraph"
            disabled={readOnly || (!inkState.paragraph && !hasAction("paragraph"))}
            onClick={() => {
              if (!inkState.paragraph) runAction("paragraph");
            }}
          >
            <MenuRow
              icon={<WritingCommandIcon command="text" />}
              label={gt`Paragraph`}
              shortcut={menuShortcut("latex.paragraph")}
            />
          </DockCommandRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup value={currentStyleValue}>
          {headingStyles.map(({ level, label, command }) => {
            const actionName = (
              headingNumbered ? `heading${level}` : `heading${level}Unnumbered`
            ) as InkAction;
            const supported = level >= 1 && level <= 3 && hasAction(actionName);
            return (
              <DockCommandRadioItem
                key={level}
                value={String(level)}
                disabled={readOnly || !supported}
                onClick={() => {
                  if (supported) runAction(actionName);
                }}
              >
                <MenuRow
                  icon={headingIcon(level)}
                  label={messages(label)}
                  shortcut={
                    command === "section" || command === "subsection" || command === "subsubsection"
                      ? menuShortcut(`latex.${command}`)
                      : undefined
                  }
                />
              </DockCommandRadioItem>
            );
          })}
        </MenuRadioGroup>
        <MenuCheckboxItem
          variant="switch"
          checked={headingNumbered}
          disabled={readOnly || (Boolean(inkState.heading) && !hasAction("toggleHeadingNumbered"))}
          closeOnClick={false}
          onCheckedChange={(numbered) => {
            if (readOnly) return;
            setNewHeadingNumbered(numbered);
            if (inkState.heading && inkState.heading.numbered !== numbered)
              runAction("toggleHeadingNumbered");
          }}
        >
          <T>Numbered headings</T>
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuRadioGroup value={currentStyleValue}>
          <DockCommandRadioItem
            value="quote"
            disabled={readOnly || !hasAction("quote")}
            onClick={() => runAction(inkState.callout === "quote" ? "paragraph" : "quote")}
          >
            <MenuRow
              icon={<WritingCommandIcon command="quote" />}
              label={messages(WRITING_COMMAND_LABELS.quote)}
            />
          </DockCommandRadioItem>
          <DockCommandRadioItem
            value="quotation"
            disabled={readOnly || !hasAction("quotation")}
            onClick={() => runAction(inkState.callout === "quotation" ? "paragraph" : "quotation")}
          >
            <MenuRow label={gt`Long quotation`} />
          </DockCommandRadioItem>
        </MenuRadioGroup>
      </>
    ),
    formatting: (
      <>
        {formatActions.map((action) => (
          <DockCommandCheckboxItem
            key={action.id}
            keepOpen={!mathActive}
            checked={action.active}
            disabled={action.disabled}
            aria-keyshortcuts={commandShortcut(action.id)?.ariaKeyShortcuts}
            data-shortcut-command={action.id}
            onClick={action.action}
          >
            <MenuRow
              icon={action.icon}
              label={action.label}
              shortcut={commandShortcut(action.id)}
            />
          </DockCommandCheckboxItem>
        ))}
        <MenuSeparator />
        <DockCommandItem
          disabled={readOnly || mathActive || !formattingAvailable}
          onClick={() =>
            setPaint(
              inkState.styles.filter((s): s is "bold" | "italic" => s === "bold" || s === "italic"),
            )
          }
        >
          <T>Copy bold and italic</T>
        </DockCommandItem>
        <DockCommandItem
          disabled={readOnly || mathActive || !formattingAvailable || !paint}
          onClick={() => {
            if (!paint) return;
            for (const style of ["bold", "italic"] as const) {
              const has = inkState.styles.includes(style);
              if (paint.includes(style) !== has) runAction(style);
            }
          }}
        >
          <T>Apply copied formatting</T>
        </DockCommandItem>
        <MenuSeparator />
        <DockCommandItem
          keepOpen
          disabled={readOnly || mathActive || !hasAction("clearFormatting")}
          aria-keyshortcuts={commandShortcut("latex.clearFormatting")?.ariaKeyShortcuts}
          data-shortcut-command="latex.clearFormatting"
          onClick={() => runAction("clearFormatting")}
        >
          <MenuRow
            icon={<WritingCommandIcon command="clearFormatting" />}
            label={messages(WRITING_COMMAND_LABELS.clearFormatting)}
            shortcut={commandShortcut("latex.clearFormatting")}
          />
        </DockCommandItem>
      </>
    ),
    formattingScope: "latex" as const,
    font: (
      <FontControls
        family={null}
        size={null}
        familyMixed={false}
        sizeMixed={false}
        disabled={readOnly || mathActive || !formattingAvailable}
        isAvailable={(name) => latexFontAvailable(fontEngine, name)}
        unavailableNote={gt`Needs XeLaTeX or LuaLaTeX`}
        onFamily={(family) => {
          const kind =
            family && /sans|helvetica|arial|inter/iu.test(family)
              ? "sans"
              : family && /mono|courier|code/iu.test(family)
                ? "mono"
                : "serif";
          runInkCommand({ kind: "setFontFamily", family: kind });
        }}
        onSize={(sizePt) => {
          const scale =
            sizePt === null
              ? "normalsize"
              : sizePt <= 7
                ? "tiny"
                : sizePt <= 8
                  ? "footnotesize"
                  : sizePt <= 9
                    ? "small"
                    : sizePt <= 11
                      ? "normalsize"
                      : sizePt <= 13
                        ? "large"
                        : sizePt <= 15
                          ? "Large"
                          : sizePt <= 18
                            ? "LARGE"
                            : "huge";
          runInkCommand({ kind: "setFontSize", scale });
        }}
        onStep={(steps) => {
          runInkCommand({ kind: "setFontSize", scale: steps > 0 ? "large" : "small" });
        }}
      />
    ),
    alignment: (
      <MenuRadioGroup
        value={
          inkState.alignment === "left"
            ? "flushleft"
            : inkState.alignment === "right"
              ? "flushright"
              : "justified"
        }
      >
        <DockCommandRadioItem
          value="flushleft"
          disabled={readOnly || !hasAction("flushleft")}
          onClick={() => runAction(inkState.alignment === "left" ? "paragraph" : "flushleft")}
        >
          <MenuRow label={gt`Left-aligned text`} />
        </DockCommandRadioItem>
        <DockCommandRadioItem
          value="flushright"
          disabled={readOnly || !hasAction("flushright")}
          onClick={() => runAction(inkState.alignment === "right" ? "paragraph" : "flushright")}
        >
          <MenuRow label={gt`Right-aligned text`} />
        </DockCommandRadioItem>
      </MenuRadioGroup>
    ),
    commandScope: "latex",
  };
  const writingTextTools = <TextMenu {...writingTextContents} disabled={readOnly} />;

  const listValue =
    inkState.list === "bullet"
      ? "bulletList"
      : inkState.list === "ordered"
        ? "orderedList"
        : "none";
  const activeListLabel =
    inkState.list === "ordered"
      ? gt`List: Numbered`
      : inkState.list === "bullet"
        ? gt`List: Bullet`
        : gt`List: None`;
  const listMenu = (
    <MenuRadioGroup value={listValue}>
      {(
        [
          {
            value: "bulletList" as const,
            label: messages(WRITING_COMMAND_LABELS.bulletList),
            icon: <WritingCommandIcon command="bulletList" />,
            shortcut: menuShortcut("latex.bulletList"),
          },
          {
            value: "orderedList" as const,
            label: messages(WRITING_COMMAND_LABELS.numberedList),
            icon: <WritingCommandIcon command="numberedList" />,
            shortcut: menuShortcut("latex.orderedList"),
          },
        ] as const
      ).map(({ value, label, icon, shortcut }) => (
        <DockCommandRadioItem
          key={value}
          value={value}
          disabled={readOnly || !hasAction(value)}
          aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
          onClick={() => runAction(value)}
        >
          <MenuRow icon={icon} label={label} shortcut={shortcut} />
        </DockCommandRadioItem>
      ))}
      <MenuSeparator />
      <DockCommandRadioItem
        value="none"
        disabled={readOnly || (Boolean(inkState.list) && !hasAction("paragraph"))}
        onClick={() => {
          if (inkState.list) runAction("paragraph");
        }}
      >
        <MenuRow
          icon={<WritingCommandIcon command="noList" />}
          label={messages(WRITING_COMMAND_LABELS.noList)}
        />
      </DockCommandRadioItem>
    </MenuRadioGroup>
  );
  const writingListTools = (
    <>
      <DockMenu
        commandScope="latex"
        label={activeListLabel}
        icon={
          <WritingCommandIcon
            command={inkState.list === "ordered" ? "numberedList" : "bulletList"}
          />
        }
        disabled={readOnly}
        popupClassName="w-48"
      >
        {listMenu}
      </DockMenu>
      <DockDivider />
    </>
  );

  return { newHeadingNumbered, writingTextTools, writingTextContents, listMenu, writingListTools };
}
