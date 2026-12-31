import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentsWithScope, readEnvironmentScope } from "../../state/session";
import {
  ChevronDownIcon,
  CircleXIcon,
  EllipsisIcon,
  FileIcon,
  FileJsonIcon,
  FileTextIcon,
  KeyboardIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  SigmaIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  memo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type {
  KeybindingCommand,
  KeybindingRule,
  KeybindingWhenNode,
} from "@t3tools/contracts/keybindings";
import type {
  ServerConfigIssue,
  ServerRemoveKeybindingInput,
  ServerUpsertKeybindingInput,
} from "@t3tools/contracts/server";
import {
  mergeWithDefaultKeybindings,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";
import {
  keybindingIssueReason,
  removableKeybindingIssueTarget,
} from "@t3tools/client-runtime/keybinding-issues";
import {
  omitUnsetWhenConditions,
  unsetWhenCondition,
} from "@t3tools/client-runtime/keybinding-when";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { isElectron } from "../../env";
import { useOpenInPreferredEditor } from "../../editorPreferences";
import { formatShortcutLabel } from "../../keybindings";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useSettingsScope } from "./SettingsScopeContext";
import { useClientSettings } from "../../hooks/useSettings";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import {
  Combobox,
  ComboboxTrigger,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxEmpty,
  ComboboxList,
  ComboboxItem,
} from "../ui/combobox";
import {
  SelectButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Toggle } from "../ui/toggle";
import { toastManager } from "../ui/toast";
import {
  buildKeybindingRows,
  filterKeybindingRows,
  KEYBINDING_SOURCE_LABELS,
  buildKeybindingCommandOptions,
  buildWhenVariableOptions,
  commandLabel,
  commandMatchesQuery,
  DEFAULT_WHEN_VARIABLE,
  isKnownWhenVariable,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  parseWhenExpressionDraft,
  groupKeybindingRows,
  type KeybindingCommandOption,
  type KeybindingRow,
  type WhenVariableOption,
  unknownWhenVariables,
  whenAstToExpression,
  whenNodeRemoveLabel,
} from "./KeybindingsSettings.logic";
import { KEYBINDING_ISSUES_ANCHOR_ID } from "../KeybindingsUpdateToast.logic";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";

import { keybindingSearchAnchorId, useSearchableSetting } from "./settingsSearch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAtomCommand } from "../../state/use-atom-command";
import { AuthoringKeybindingsSettings } from "../../scient/keyboard/AuthoringKeybindingsSettings";
import { ShortcutKeys, SHORTCUT_PILL_BUTTON_CLASS, SHORTCUT_ROW_CLASS } from "./ShortcutRow";
import { type KeyboardScope } from "../../scient/keyboard/catalog";
import { isMacKeyboard } from "../../scient/keyboard/keys";
import {
  authoringCommands as getAuthoringCommands,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../../scient/keyboard/preferences";
import {
  SettingsSourceGroup,
  SettingsSourcePanel,
  SettingsSourceStrip,
  SettingsSourceStripItem,
} from "./SettingsSourceStrip";
// SCIENT-FORK:START — Notebook keys.
import { NotebookShortcuts } from "../../scient/notebook/NotebookShortcuts";
// SCIENT-FORK:END

type KeybindingSection = "general" | KeyboardScope;
// SCIENT-FORK: format names in the shortcut sections stay English.
const MARKDOWN_SECTION_NAME = "Markdown";
const PDF_SECTION_NAME = "PDF";
function KeybindingsSearchInput({
  query,
  onChange,
  inputRef,
}: {
  query: string;
  onChange: (next: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const gt = useGT();
  return (
    <InputGroup className="min-w-0 basis-full **:[input]:h-9 sm:basis-0 sm:flex-1 sm:**:[input]:h-8">
      <InputGroupAddon>
        <SearchIcon aria-hidden className="size-3.5" />
      </InputGroupAddon>
      {/* Native search inputs clear on Escape even during IME composition. */}
      <InputGroupInput
        ref={inputRef}
        type="text"
        role="searchbox"
        enterKeyHint="search"
        value={query}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (!isBareEscape(event) || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          event.preventDefault();
          if (query.length > 0 || event.repeat) {
            event.stopPropagation();
            onChange("");
          } else event.currentTarget.blur();
        }}
        placeholder={gt`Search shortcuts`}
        aria-label={gt`Search shortcuts`}
        size="sm"
      />
    </InputGroup>
  );
}

type BooleanOperator = "and" | "or";

function flattenWhenChildren(
  node: KeybindingWhenNode,
  operator: BooleanOperator,
): KeybindingWhenNode[] {
  if (node.type !== operator) return [node];
  return [
    ...flattenWhenChildren(node.left, operator),
    ...flattenWhenChildren(node.right, operator),
  ];
}

function buildWhenExpressionGroup(
  children: readonly KeybindingWhenNode[],
  operator: BooleanOperator,
): KeybindingWhenNode | undefined {
  const first = children[0];
  if (!first) return undefined;
  return children.slice(1).reduce<KeybindingWhenNode>(
    (left, right) => ({
      type: operator,
      left,
      right,
    }),
    first,
  );
}

function conditionParts(node: KeybindingWhenNode): { identifier: string; negated: boolean } | null {
  if (node.type === "identifier") return { identifier: node.name, negated: false };
  if (node.type === "not" && node.node.type === "identifier") {
    return { identifier: node.node.name, negated: true };
  }
  return null;
}

function setConditionIdentifier(node: KeybindingWhenNode, identifier: string): KeybindingWhenNode {
  const parts = conditionParts(node);
  if (!parts) return node;
  const next: KeybindingWhenNode = { type: "identifier", name: identifier };
  return parts.negated ? { type: "not", node: next } : next;
}

function setConditionNegated(node: KeybindingWhenNode, negated: boolean): KeybindingWhenNode {
  const parts = conditionParts(node);
  if (!parts) return negated ? { type: "not", node } : node;
  const identifier: KeybindingWhenNode = { type: "identifier", name: parts.identifier };
  return negated ? { type: "not", node: identifier } : identifier;
}

function defaultWhenCondition(): KeybindingWhenNode {
  return { type: "identifier", name: DEFAULT_WHEN_VARIABLE };
}

function defaultWhenGroup(operator: BooleanOperator = "and"): KeybindingWhenNode {
  return {
    type: operator,
    left: defaultWhenCondition(),
    right: { type: "not", node: defaultWhenCondition() },
  };
}

function WarningTooltipIcon({
  label,
  focusable = true,
  className,
  children,
}: {
  label: string;
  focusable?: boolean;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={focusable ? 0 : undefined}
          aria-label={label}
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-warning outline-none transition-colors hover:bg-warning/10 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-warning/25",
            className,
          )}
        />
      }
      label={children}
    >
      <TriangleAlertIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function UnknownWhenVariableWarning({
  identifiers,
  focusable = true,
}: {
  identifiers: ReadonlyArray<string>;
  focusable?: boolean;
}) {
  const gt = useGT();
  if (identifiers.length === 0) return null;
  const label =
    identifiers.length === 1
      ? gt`Unknown condition: ${{ condition: identifiers[0] }}`
      : gt`Unknown conditions: ${{ conditions: identifiers.join(", ") }}`;

  return (
    <WarningTooltipIcon label={label} focusable={focusable} className="size-4.5">
      <T>
        Scient does not recognize this condition yet. It can still be saved, but it may not match
        unless the runtime provides it.
      </T>
    </WarningTooltipIcon>
  );
}

function KeybindingConflictWarning({ labels }: { labels: ReadonlyArray<string> }) {
  const gt = useGT();
  if (labels.length === 0) return null;
  const description =
    labels.length === 1
      ? gt`Conflicts with ${{ command: labels[0] }}.`
      : labels.length > 3
        ? gt`Conflicts with ${{ commands: labels.slice(0, 3).join(", ") }}, and more.`
        : gt`Conflicts with ${{ commands: labels.slice(0, 3).join(", ") }}.`;

  return (
    <WarningTooltipIcon label={description}>
      {description} <T>The most recent matching binding wins when both conditions can apply.</T>
    </WarningTooltipIcon>
  );
}

function WhenVariableSelect({
  value,
  variables,
  unknownIdentifiers,
  onChange,
}: {
  value: string;
  variables: ReadonlyArray<WhenVariableOption>;
  unknownIdentifiers?: ReadonlyArray<string>;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const options = value === "" || variables.includes(value) ? variables : [value, ...variables];

  return (
    <Select value={value || null} onValueChange={(nextValue) => nextValue && onChange(nextValue)}>
      <SelectTrigger size="compact" className="min-w-0 flex-1">
        <SelectValue placeholder={gt`Condition`} />
        {unknownIdentifiers && unknownIdentifiers.length > 0 ? (
          <UnknownWhenVariableWarning identifiers={unknownIdentifiers} focusable={false} />
        ) : null}
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} matchTriggerWidth={false} className="max-h-72">
        {options.map((option) => (
          <SelectItem key={option} value={option} className="w-full">
            <span className="truncate">{option}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function WhenExpressionRemoveButton({
  label,
  className,
  onRemove,
}: {
  label: string;
  className?: string | undefined;
  onRemove: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("size-7", className)}
            aria-label={label}
            onClick={onRemove}
          />
        }
      >
        <MinusIcon aria-hidden className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function WhenExpressionNodeEditor({
  node,
  variables,
  depth = 0,
  onChange,
  onRemove,
}: {
  node: KeybindingWhenNode;
  variables: ReadonlyArray<WhenVariableOption>;
  depth?: number;
  onChange: (node: KeybindingWhenNode) => void;
  onRemove?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const condition = conditionParts(node);

  if (condition) {
    const unknownIdentifiers =
      condition.identifier === "" || isKnownWhenVariable(condition.identifier)
        ? []
        : [condition.identifier];

    return (
      <div className="flex items-center gap-2 rounded-md border border-border/70 bg-background/60 px-2 py-2">
        <Toggle
          pressed={condition.negated}
          onPressedChange={(pressed) => onChange(setConditionNegated(node, pressed))}
          aria-label={
            condition.identifier
              ? gt`Negate ${{ condition: condition.identifier }}`
              : gt`Negate condition`
          }
          variant="outline"
          size="compact"
          className="min-w-10"
        >
          {gt({ context: "logical negation toggle" })`Not`}
        </Toggle>
        <WhenVariableSelect
          value={condition.identifier}
          variables={variables}
          unknownIdentifiers={unknownIdentifiers}
          onChange={(value) => onChange(setConditionIdentifier(node, value))}
        />
        {onRemove ? (
          <WhenExpressionRemoveButton
            label={whenNodeRemoveLabel(node, depth, m)}
            onRemove={onRemove}
          />
        ) : null}
      </div>
    );
  }

  if (node.type === "not") {
    return (
      <div
        className={cn(
          "space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2",
          depth > 0 && "border-border/50 bg-background/50",
        )}
      >
        <div className="flex items-center gap-2">
          <Toggle
            pressed
            onPressedChange={(pressed) => onChange(pressed ? node : node.node)}
            aria-label={gt`Negate group`}
            variant="outline"
            size="compact"
            className="min-w-10"
          >
            {gt({ context: "logical negation toggle" })`Not`}
          </Toggle>
          {onRemove ? (
            <WhenExpressionRemoveButton
              label={whenNodeRemoveLabel(node, depth, m)}
              className="ms-auto"
              onRemove={onRemove}
            />
          ) : null}
        </div>
        <div className="relative ps-4">
          <span className="absolute top-0 bottom-0 start-1.5 w-px bg-border/70" aria-hidden />
          <span className="absolute top-4 start-1.5 h-px w-2.5 bg-border/70" aria-hidden />
          <WhenExpressionNodeEditor
            node={node.node}
            variables={variables}
            depth={depth + 1}
            onChange={(next) => onChange({ type: "not", node: next })}
          />
        </div>
      </div>
    );
  }

  const operator: BooleanOperator = node.type === "or" ? "or" : "and";
  const children = flattenWhenChildren(node, operator);
  const childKeyCounts = new Map<string, number>();
  const childEntries = children.map((child) => {
    const baseKey = `${child.type}-${whenAstToExpression(child)}`;
    const count = childKeyCounts.get(baseKey) ?? 0;
    childKeyCounts.set(baseKey, count + 1);
    return { child, key: count === 0 ? baseKey : `${baseKey}-${count}` };
  });

  const updateChild = (target: KeybindingWhenNode, next: KeybindingWhenNode) => {
    let didUpdate = false;
    const nextChildren = children.map((child) => {
      if (!didUpdate && child === target) {
        didUpdate = true;
        return next;
      }
      return child;
    });
    const nextNode = buildWhenExpressionGroup(nextChildren, operator);
    if (nextNode) onChange(nextNode);
  };

  const removeChild = (target: KeybindingWhenNode) => {
    let didRemove = false;
    const nextChildren = children.filter((child) => {
      if (!didRemove && child === target) {
        didRemove = true;
        return false;
      }
      return true;
    });
    const nextNode = buildWhenExpressionGroup(nextChildren, operator);
    if (nextNode) {
      onChange(nextNode);
    } else {
      onChange(defaultWhenCondition());
    }
  };

  const setOperator = (nextOperator: BooleanOperator) => {
    if (nextOperator === operator) return;
    const nextNode = buildWhenExpressionGroup(children, nextOperator);
    if (nextNode) onChange(nextNode);
  };

  const addCondition = () => {
    const nextNode = buildWhenExpressionGroup([...children, unsetWhenCondition()], operator);
    if (nextNode) onChange(nextNode);
  };

  const addGroup = () => {
    const nestedOperator: BooleanOperator = operator === "and" ? "or" : "and";
    const group: KeybindingWhenNode = {
      type: nestedOperator,
      left: defaultWhenCondition(),
      right: { type: "not", node: defaultWhenCondition() },
    };
    const nextNode = buildWhenExpressionGroup([...children, group], operator);
    if (nextNode) onChange(nextNode);
  };

  const operatorLabels: Record<BooleanOperator, string> = {
    and: gt({ context: "logical operator in a when clause" })`and`,
    or: gt({ context: "logical operator in a when clause" })`or`,
  };

  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border border-border/60 bg-muted/10 p-2",
        depth > 0 && "border-border/70 bg-background/55",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={operator}
          items={operatorLabels}
          onValueChange={(value) => setOperator(value as BooleanOperator)}
        >
          <SelectTrigger size="compact" className="w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} matchTriggerWidth={false}>
            <SelectItem value="and">{operatorLabels.and}</SelectItem>
            <SelectItem value="or">{operatorLabels.or}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" variant="outline" size="compact" onClick={addCondition}>
          <PlusIcon className="size-3.5" />
          {gt({ context: "button, adds a when-clause condition" })`Condition`}
        </Button>
        <Button type="button" variant="outline" size="compact" onClick={addGroup}>
          <PlusIcon className="size-3.5" />
          {gt({ context: "button, adds a group of when-clause conditions" })`Group`}
        </Button>
        {onRemove ? (
          <WhenExpressionRemoveButton
            label={whenNodeRemoveLabel(node, depth, m)}
            className="ms-auto"
            onRemove={onRemove}
          />
        ) : null}
      </div>
      <div className="space-y-2">
        {childEntries.map(({ child, key }) => (
          <div key={key} className="relative ps-4">
            <span
              className={cn(
                "absolute top-0 bottom-0 start-1.5 w-px",
                depth === 0 ? "bg-border" : "bg-border/70",
              )}
              aria-hidden
            />
            <span
              className={cn(
                "absolute top-4 start-1.5 h-px w-2.5",
                depth === 0 ? "bg-border" : "bg-border/70",
              )}
              aria-hidden
            />
            <WhenExpressionNodeEditor
              node={child}
              variables={variables}
              depth={depth + 1}
              onChange={(next) => updateChild(child, next)}
              onRemove={() => removeChild(child)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function WhenExpressionBuilder({
  value,
  variables,
  onChange,
  onValidityChange,
}: {
  value: KeybindingWhenNode | undefined;
  variables: ReadonlyArray<WhenVariableOption>;
  onChange: (value: KeybindingWhenNode | undefined) => void;
  onValidityChange?: (valid: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const expression = whenAstToExpression(omitUnsetWhenConditions(value));
  const [expressionDraft, setExpressionDraft] = useState(expression);
  const parseResult = parseWhenExpressionDraft(expressionDraft, m);
  const parseError = parseResult.ok ? null : parseResult.message;
  const hasParseError = parseError !== null;
  const unknownIdentifiers = parseResult.ok ? unknownWhenVariables(parseResult.value) : [];

  const updateExpressionDraft = (nextExpression: string) => {
    setExpressionDraft(nextExpression);
    const nextResult = parseWhenExpressionDraft(nextExpression, m);
    onValidityChange?.(nextResult.ok);
    if (nextResult.ok) {
      onChange(nextResult.value);
    }
  };

  const updateExpressionValue = (nextValue: KeybindingWhenNode | undefined) => {
    setExpressionDraft(whenAstToExpression(omitUnsetWhenConditions(nextValue)));
    onValidityChange?.(true);
    onChange(nextValue);
  };

  const addRootCondition = () => {
    if (!value) {
      updateExpressionValue(unsetWhenCondition());
      return;
    }
    updateExpressionValue({ type: "and", left: value, right: unsetWhenCondition() });
  };

  const addRootGroup = () => {
    const group = defaultWhenGroup("or");
    if (!value) {
      updateExpressionValue(group);
      return;
    }
    updateExpressionValue({ type: "and", left: value, right: group });
  };

  return (
    <div className="w-[min(34rem,calc(100vw-2rem))] space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            {gt({ context: "heading for keybinding conditions" })`When`}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="compact"
            disabled={hasParseError}
            onClick={addRootCondition}
          >
            <PlusIcon className="size-3.5" />
            {gt({ context: "button, adds a when-clause condition" })`Condition`}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="compact"
            disabled={hasParseError}
            onClick={addRootGroup}
          >
            <PlusIcon className="size-3.5" />
            {gt({ context: "button, adds a group of when-clause conditions" })`Group`}
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <InputGroup>
          <InputGroupInput
            value={expressionDraft}
            onChange={(event) => updateExpressionDraft(event.currentTarget.value)}
            placeholder={gt`Always`}
            aria-invalid={hasParseError}
            aria-label={gt`When expression`}
            size="compact"
            font="mono"
          />
          {unknownIdentifiers.length > 0 ? (
            <InputGroupAddon align="inline-end">
              <UnknownWhenVariableWarning identifiers={unknownIdentifiers} />
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        {parseError ? (
          <div className="flex items-center gap-1.5 text-2xs text-destructive">
            <CircleXIcon className="size-3.5" />
            {parseError}
          </div>
        ) : null}
      </div>

      <div className="relative">
        <div inert={hasParseError}>
          {value ? (
            <WhenExpressionNodeEditor
              node={value}
              variables={variables}
              onChange={updateExpressionValue}
              onRemove={() => updateExpressionValue(undefined)}
            />
          ) : (
            <div className="rounded-md border border-dashed border-border/80 bg-muted/15 p-3">
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="compact" onClick={addRootCondition}>
                  <PlusIcon className="size-3.5" />
                  {gt({ context: "button, adds a when-clause condition" })`Condition`}
                </Button>
                <Button type="button" variant="outline" size="compact" onClick={addRootGroup}>
                  <PlusIcon className="size-3.5" />
                  {gt({ context: "button, adds a group of when-clause conditions" })`Group`}
                </Button>
              </div>
            </div>
          )}
        </div>
        {parseError ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border border-destructive/30 bg-background/75 p-4 text-center text-xs text-destructive backdrop-blur-px">
            <T>Fix the expression above to continue editing visually.</T>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type KeybindingRowDraftState = {
  keyDraft: string;
  whenDraft: KeybindingWhenNode | undefined;
  isRecording: boolean;
  isWhenDraftValid: boolean;
};

function createKeybindingRowDraft(row: KeybindingRow): KeybindingRowDraftState {
  return {
    keyDraft: row.key,
    whenDraft: row.binding?.whenAst,
    isRecording: false,
    isWhenDraftValid: true,
  };
}

function keybindingRowDraftReducer(
  state: KeybindingRowDraftState,
  patch: Partial<KeybindingRowDraftState>,
): KeybindingRowDraftState {
  return { ...state, ...patch };
}

function rowKeybindingTarget(row: KeybindingRow): KeybindingRule {
  return {
    command: row.command,
    key: row.key,
    ...(row.when.trim().length > 0 ? { when: row.when } : {}),
  };
}

// Esc with a modifier is not a cancel.
function isBareEscape(event: KeyboardEvent<HTMLInputElement>) {
  return (
    event.key === "Escape" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
  );
}

function useKeybindingRowEditor({
  row,
  allRows,
  onSave,
}: {
  row: KeybindingRow;
  allRows: ReadonlyArray<KeybindingRow>;
  onSave: (input: ServerUpsertKeybindingInput) => void;
}) {
  const m = useMessages();
  const [draft, setDraft] = useReducer(keybindingRowDraftReducer, row, createKeybindingRowDraft);
  const pillRef = useRef<HTMLButtonElement>(null);
  const { keyDraft, whenDraft, isRecording, isWhenDraftValid } = draft;
  const whenDraftExpression = whenAstToExpression(omitUnsetWhenConditions(whenDraft));
  const isDirty = keyDraft !== row.key || whenDraftExpression !== row.when;
  const conflictLabels = keybindingConflictLabels(
    allRows,
    {
      rowId: row.id,
      key: keyDraft,
      when: whenDraftExpression,
    },
    navigator.platform,
    m,
  );

  // Giving an unassigned row a shortcut brings back its default condition.
  const setKeyDraft = (next: string, patch: Partial<KeybindingRowDraftState> = {}) =>
    setDraft({
      ...patch,
      keyDraft: next,
      ...(row.isUnassigned && whenDraftExpression === "false"
        ? { whenDraft: parseKeybindingWhenExpression(row.defaultWhen) ?? undefined }
        : {}),
    });

  const save = () => {
    onSave({
      command: row.command,
      key: keyDraft,
      when: whenDraftExpression.trim().length > 0 ? whenDraftExpression : undefined,
      ...(row.binding ? { replace: rowKeybindingTarget(row) } : {}),
    });
  };

  const captureKeybinding = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab" && !isRecording) return;
    event.preventDefault();
    // An unhandled Escape closes the settings page.
    if (event.key === "Escape") event.stopPropagation();
    if (isBareEscape(event)) {
      const field = event.currentTarget;
      flushSync(() =>
        setDraft({
          keyDraft: row.key,
          isRecording: false,
          ...(row.isUnassigned && whenDraftExpression === row.defaultWhen
            ? { whenDraft: parseKeybindingWhenExpression(row.when) ?? undefined }
            : {}),
        }),
      );
      // The field may unmount for the pill; focus would otherwise drop to the page.
      if (pillRef.current) pillRef.current.focus();
      else field.blur();
      return;
    }
    const next = keybindingFromKeyboardEvent(event.nativeEvent, navigator.platform, {
      layoutCharacter: true,
    });
    if (!next) return;
    setKeyDraft(next, { isRecording: false });
  };

  return {
    keyDraft,
    whenDraft,
    isRecording,
    isWhenDraftValid,
    whenDraftExpression,
    isDirty,
    conflictLabels,
    setDraft,
    setKeyDraft,
    save,
    captureKeybinding,
    pillRef,
  };
}

type KeybindingRowEditor = ReturnType<typeof useKeybindingRowEditor>;

interface KeybindingRowActions {
  allRows: ReadonlyArray<KeybindingRow>;
  variables: ReadonlyArray<WhenVariableOption>;
  onSave: (input: ServerUpsertKeybindingInput, closesNewRow?: boolean) => void;
  onReset: (row: KeybindingRow) => void;
  onUnassign: (row: KeybindingRow) => void;
  onRemove: (row: KeybindingRow) => void;
}

type KeybindingRowProps = KeybindingRowActions & {
  row: KeybindingRow;
  isSaving: boolean;
  anchorId?: string | undefined;
};

function KeybindingKeyControl({
  row,
  editor,
  isSaving,
  pillClassName,
}: {
  row: KeybindingRow;
  editor: KeybindingRowEditor;
  isSaving: boolean;
  pillClassName?: string | undefined;
}) {
  const {
    keyDraft,
    isRecording,
    isDirty,
    isWhenDraftValid,
    setDraft,
    setKeyDraft,
    save,
    captureKeybinding,
    pillRef,
  } = editor;
  const gt = useGT();
  const m = useMessages();
  const showPill = !isRecording && !isDirty;

  return (
    <>
      {isDirty ? (
        <Button
          size="sm"
          disabled={isSaving || keyDraft.trim().length === 0 || !isWhenDraftValid}
          onClick={save}
        >
          {isSaving ? gt`Saving` : gt({ context: "verb" })`Save`}
        </Button>
      ) : null}
      {showPill ? (
        <button
          ref={pillRef}
          type="button"
          onClick={() => setDraft({ isRecording: true })}
          aria-label={gt`Edit shortcut for ${{ command: commandLabel(row.command, m) }}: ${{
            shortcut:
              row.isUnassigned || !row.binding
                ? gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`
                : formatShortcutLabel(row.binding.shortcut),
          }}`}
          className={cn(SHORTCUT_PILL_BUTTON_CLASS, pillClassName)}
        >
          {row.isUnassigned || !row.binding ? (
            <span className="text-sm text-muted-foreground">
              <T context="keyboard shortcut with no key assigned">Unassigned</T>
            </span>
          ) : (
            <ShortcutKeys value={row.key} />
          )}
        </button>
      ) : (
        <Input
          data-keybinding-capture=""
          autoFocus={isRecording}
          aria-label={gt`Keybinding for ${{ command: commandLabel(row.command, m) }}`}
          value={isRecording ? "" : keyDraft}
          placeholder={isRecording ? gt`Press shortcut` : gt`Unassigned`}
          size="sm"
          font="mono"
          className="w-44"
          onFocus={() => setDraft({ isRecording: true })}
          onBlur={() => setDraft({ isRecording: false })}
          onChange={(event) => setKeyDraft(event.currentTarget.value)}
          onKeyDown={captureKeybinding}
        />
      )}
    </>
  );
}

function WhenClauseControl({
  editLabel,
  expression,
  value,
  variables,
  onChange,
  onValidityChange,
}: {
  editLabel: string;
  expression: string;
  value: KeybindingWhenNode | undefined;
  variables: ReadonlyArray<WhenVariableOption>;
  onChange: (value: KeybindingWhenNode | undefined) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const gt = useGT();
  const [openCount, setOpenCount] = useState(0);
  const handleOpenChange = (open: boolean) => {
    if (open) setOpenCount((count) => count + 1);
    else onValidityChange(true);
  };

  return (
    <Popover onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            variant={expression ? "ghost" : "ghost-muted"}
            size="micro"
            className="min-w-0 shrink"
          />
        }
        aria-label={editLabel}
      >
        {/* A when clause is code: "!terminalFocus" reads left to right. */}
        <span className="truncate font-mono" dir={expression ? "ltr" : undefined}>
          {expression || gt`Always`}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6}>
        <WhenExpressionBuilder
          key={openCount}
          value={value}
          variables={variables}
          onChange={onChange}
          onValidityChange={onValidityChange}
        />
      </PopoverContent>
    </Popover>
  );
}

function KeybindingRowMenu({
  row,
  isSaving,
  onReset,
  onUnassign,
  onRemove,
}: {
  row: KeybindingRow;
  isSaving: boolean;
  onReset: (row: KeybindingRow) => void;
  onUnassign: (row: KeybindingRow) => void;
  onRemove: (row: KeybindingRow) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canReset = row.source === "Custom" && row.defaultKey !== null;
  const canUnassign = row.source === "Default" && row.binding !== null;
  // Reset to default is the way back; removing would drop the default for good.
  const canRemove = row.source !== "Default" && !row.isUnassigned;
  if (!canReset && !canUnassign && !canRemove) return null;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            disabled={isSaving}
            aria-label={gt`Actions for ${{ command: commandLabel(row.command, m) }}`}
          />
        }
      >
        <EllipsisIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end">
        {canReset ? (
          <MenuItem disabled={isSaving} onClick={() => onReset(row)}>
            <T>Reset to default</T>
          </MenuItem>
        ) : null}
        {canUnassign ? (
          <MenuItem variant="destructive" disabled={isSaving} onClick={() => onUnassign(row)}>
            {gt({ context: "verb, removes the key from a keyboard shortcut" })`Unassign`}
          </MenuItem>
        ) : null}
        {canRemove ? (
          <MenuItem variant="destructive" disabled={isSaving} onClick={() => onRemove(row)}>
            {gt({ context: "verb, removes a keybinding" })`Remove`}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function KeybindingSourceBadge({ source }: { source: KeybindingRow["source"] }) {
  const m = useMessages();
  if (source === "Default") return null;
  return (
    <Badge variant="outline" size="sm">
      {m(KEYBINDING_SOURCE_LABELS[source])}
    </Badge>
  );
}

function KeybindingRowTitle({ row }: { row: KeybindingRow }) {
  const m = useMessages();
  return (
    <SharedTooltipTrigger render={<span className="flex items-center gap-2" />} label={row.command}>
      {commandLabel(row.command, m)}
      <KeybindingSourceBadge source={row.source} />
    </SharedTooltipTrigger>
  );
}

function KeybindingRowWhen({
  row,
  editor,
  variables,
}: {
  row: KeybindingRow;
  editor: KeybindingRowEditor;
  variables: ReadonlyArray<WhenVariableOption>;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <span className="flex h-6 items-center gap-1.5">
      <span className="text-xs leading-none text-muted-foreground/70">
        {gt({ context: "heading for keybinding conditions" })`When`}
      </span>
      <WhenClauseControl
        editLabel={gt`Edit when clause for ${{ command: commandLabel(row.command, m) }}`}
        expression={editor.whenDraftExpression}
        value={editor.whenDraft}
        variables={variables}
        onChange={(whenDraft) => editor.setDraft({ whenDraft })}
        onValidityChange={(isWhenDraftValid) => editor.setDraft({ isWhenDraftValid })}
      />
    </span>
  );
}

function KeybindingHoverRowMenu(props: {
  row: KeybindingRow;
  isSaving: boolean;
  onReset: (row: KeybindingRow) => void;
  onUnassign: (row: KeybindingRow) => void;
  onRemove: (row: KeybindingRow) => void;
}) {
  return (
    <span className="flex items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
      <KeybindingRowMenu {...props} />
    </span>
  );
}

const KeybindingSettingsRow = memo(function KeybindingSettingsRow(props: KeybindingRowProps) {
  const { row, isSaving, anchorId, allRows, variables, onSave, onReset, onUnassign, onRemove } =
    props;
  const editor = useKeybindingRowEditor({ row, allRows, onSave });

  return (
    <SettingsRow
      id={anchorId}
      className={SHORTCUT_ROW_CLASS}
      title={<KeybindingRowTitle row={row} />}
      description={
        row.isUnassigned && !editor.isDirty ? (
          <T>No keyboard shortcut assigned. Click Unassigned to set one.</T>
        ) : (
          <KeybindingRowWhen row={row} editor={editor} variables={variables} />
        )
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <KeybindingConflictWarning labels={editor.conflictLabels} />
          <KeybindingHoverRowMenu
            row={row}
            isSaving={isSaving}
            onReset={onReset}
            onUnassign={onUnassign}
            onRemove={onRemove}
          />
          <KeybindingKeyControl
            row={row}
            editor={editor}
            isSaving={isSaving}
            pillClassName="-me-1.5"
          />
        </div>
      }
    />
  );
});

function useNewKeybindingDraft({
  allRows,
  onSave,
}: {
  allRows: ReadonlyArray<KeybindingRow>;
  onSave: (input: ServerUpsertKeybindingInput) => void;
}) {
  const m = useMessages();
  const [commandDraft, setCommandDraft] = useState<KeybindingCommand | "">("");
  const [draft, setDraft] = useReducer(keybindingRowDraftReducer, {
    keyDraft: "",
    whenDraft: undefined,
    isRecording: false,
    isWhenDraftValid: true,
  });
  const { keyDraft, whenDraft, isRecording, isWhenDraftValid } = draft;
  const whenDraftExpression = whenAstToExpression(omitUnsetWhenConditions(whenDraft));
  const conflictLabels = keybindingConflictLabels(
    allRows,
    {
      rowId: "new",
      key: keyDraft,
      when: whenDraftExpression,
    },
    navigator.platform,
    m,
  );
  const commandLabelText = commandDraft ? commandLabel(commandDraft, m) : null;
  const canSave = Boolean(commandDraft) && keyDraft.trim().length > 0 && isWhenDraftValid;

  const save = () => {
    if (!commandDraft) return;
    onSave({
      command: commandDraft,
      key: keyDraft,
      ...(whenDraftExpression.trim().length > 0 ? { when: whenDraftExpression } : {}),
    });
  };

  const captureKeybinding = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab" && !isRecording) return;
    event.preventDefault();
    // An unhandled Escape closes the settings page.
    if (event.key === "Escape") event.stopPropagation();
    if (isBareEscape(event)) {
      setDraft({ keyDraft: "", isRecording: false });
      event.currentTarget.blur();
      return;
    }
    const next = keybindingFromKeyboardEvent(event.nativeEvent, navigator.platform, {
      layoutCharacter: true,
    });
    if (!next) return;
    setDraft({ keyDraft: next, isRecording: false });
  };

  return {
    commandDraft,
    setCommandDraft,
    keyDraft,
    whenDraft,
    whenDraftExpression,
    isRecording,
    conflictLabels,
    commandLabelText,
    canSave,
    setDraft,
    save,
    captureKeybinding,
  };
}

type NewKeybindingDraft = ReturnType<typeof useNewKeybindingDraft>;

interface NewKeybindingProps {
  commandOptions: ReadonlyArray<KeybindingCommandOption>;
  allRows: ReadonlyArray<KeybindingRow>;
  variables: ReadonlyArray<WhenVariableOption>;
  isSaving: boolean;
  onSave: (input: ServerUpsertKeybindingInput) => void;
  onCancel: () => void;
}

function NewKeybindingCommandSelect({
  draft,
  commandOptions,
  allRows,
  className,
}: {
  draft: NewKeybindingDraft;
  commandOptions: ReadonlyArray<KeybindingCommandOption>;
  allRows: ReadonlyArray<KeybindingRow>;
  className?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const shortcutsByCommand = new Map<
    KeybindingCommand,
    Array<{ id: string; label: string; when: string }>
  >();
  for (const row of allRows) {
    for (const label of row.previewLabels) {
      const shortcuts = shortcutsByCommand.get(row.command) ?? [];
      shortcuts.push({ id: `${row.id}:${label}`, label, when: row.when });
      shortcutsByCommand.set(row.command, shortcuts);
    }
  }
  return (
    <Combobox
      items={commandOptions}
      defaultOpen
      itemToStringLabel={(command) => commandLabel(command, m)}
      filter={(command, query) => commandMatchesQuery(command, query, m)}
      autoHighlight
      value={draft.commandDraft || null}
      onValueChange={(value) => value && draft.setCommandDraft(value)}
    >
      <ComboboxTrigger
        aria-label={gt`Command`}
        render={<SelectButton size="sm" />}
        className={className}
      >
        {draft.commandDraft ? commandLabel(draft.commandDraft, m) : gt`Command`}
      </ComboboxTrigger>
      <ComboboxPopup aria-label={gt`Command`} className="w-96">
        <ComboboxSearchInput
          autoFocus
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt({ context: "search field placeholder" })`Search`}
        />
        <ComboboxEmpty>{gt`No results found.`}</ComboboxEmpty>
        <ComboboxList>
          {(command: KeybindingCommandOption) => {
            const shortcuts = shortcutsByCommand.get(command);
            return (
              <ComboboxItem key={command} value={command}>
                <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
                  <span>{commandLabel(command, m)}</span>
                  {shortcuts && (
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      {shortcuts.map((shortcut) => (
                        <Kbd key={shortcut.id} title={shortcut.when || undefined}>
                          {shortcut.label}
                        </Kbd>
                      ))}
                    </span>
                  )}
                </div>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function NewKeybindingKeyInput({
  draft,
  autoFocus = false,
  className,
}: {
  draft: NewKeybindingDraft;
  autoFocus?: boolean;
  className?: string | undefined;
}) {
  const gt = useGT();
  return (
    <Input
      data-keybinding-capture=""
      autoFocus={autoFocus}
      aria-label={
        draft.commandLabelText === null
          ? gt`Keybinding for new keybinding`
          : gt`Keybinding for ${{ command: draft.commandLabelText }}`
      }
      value={draft.isRecording ? "" : draft.keyDraft}
      placeholder={draft.isRecording ? gt`Press shortcut` : gt`Unassigned`}
      size="sm"
      font="mono"
      className={className}
      onFocus={() => draft.setDraft({ isRecording: true })}
      onBlur={() => draft.setDraft({ isRecording: false })}
      onChange={(event) => draft.setDraft({ keyDraft: event.currentTarget.value })}
      onKeyDown={draft.captureKeybinding}
    />
  );
}

function NewKeybindingWhen({
  draft,
  variables,
}: {
  draft: NewKeybindingDraft;
  variables: ReadonlyArray<WhenVariableOption>;
}) {
  const gt = useGT();
  return (
    <WhenClauseControl
      editLabel={
        draft.commandLabelText === null
          ? gt`Edit when clause for new keybinding`
          : gt`Edit when clause for ${{ command: draft.commandLabelText }}`
      }
      expression={draft.whenDraftExpression}
      value={draft.whenDraft}
      variables={variables}
      onChange={(whenDraft) => draft.setDraft({ whenDraft })}
      onValidityChange={(isWhenDraftValid) => draft.setDraft({ isWhenDraftValid })}
    />
  );
}

function NewKeybindingCancelIcon({
  isSaving,
  onCancel,
}: {
  isSaving: boolean;
  onCancel: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          disabled={isSaving}
          aria-label={gt`Cancel new keybinding`}
          onClick={onCancel}
        />
      }
      label={
        <>
          <T>Cancel</T>
        </>
      }
    >
      <XIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function NewKeybindingSettingsRow(props: NewKeybindingProps) {
  const { commandOptions, allRows, variables, isSaving, onSave, onCancel } = props;
  const draft = useNewKeybindingDraft({ allRows, onSave });
  const gt = useGT();

  return (
    <SettingsRow
      className={cn("bg-muted/15", SHORTCUT_ROW_CLASS)}
      title={gt`New keybinding`}
      description={
        <span className="flex h-6 items-center gap-1.5">
          <span className="text-xs leading-none text-muted-foreground/70">
            {gt({ context: "heading for keybinding conditions" })`When`}
          </span>
          <NewKeybindingWhen draft={draft} variables={variables} />
        </span>
      }
      control={
        <div className="flex flex-wrap items-center gap-2">
          <NewKeybindingCommandSelect
            draft={draft}
            commandOptions={commandOptions}
            allRows={allRows}
            className="w-56"
          />
          <KeybindingConflictWarning labels={draft.conflictLabels} />
          <NewKeybindingKeyInput draft={draft} className="w-44" />
          <Button size="sm" disabled={isSaving || !draft.canSave} onClick={draft.save}>
            {isSaving ? gt`Saving` : gt({ context: "verb" })`Save`}
          </Button>
          <NewKeybindingCancelIcon isSaving={isSaving} onCancel={onCancel} />
        </div>
      }
    />
  );
}

interface KeybindingsListProps extends KeybindingRowActions {
  rows: ReadonlyArray<KeybindingRow>;
  showNewWindowShortcut: boolean;
  commandOptions: ReadonlyArray<KeybindingCommandOption>;
  savingCommand: KeybindingCommand | null;
  isAddingBinding: boolean;
  onCancelAdd: () => void;
}

/** The add-binding row, one settings row per binding, and the empty state. */
function KeybindingIssueRow({
  issue,
  isRemoving,
  onRemove,
}: {
  issue: ServerConfigIssue;
  isRemoving: boolean;
  onRemove: (target: ServerRemoveKeybindingInput) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const entry = issue.kind === "keybindings.invalid-entry" ? issue.entry : undefined;
  const target = removableKeybindingIssueTarget(issue);
  const name =
    issue.kind === "keybindings.malformed-config"
      ? "keybindings.json"
      : (entry?.command ?? gt`Entry ${{ position: issue.index + 1 }}`);
  return (
    <SettingsRow
      className="rounded-none"
      title={<span className="font-mono break-all">{name}</span>}
      description={
        <>
          {m(keybindingIssueReason(issue))}
          {entry?.when ? (
            <span className="mt-0.5 block">
              {gt({ context: "heading for keybinding conditions" })`When`}{" "}
              <span className="font-mono break-all">{entry.when}</span>
            </span>
          ) : null}
        </>
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {entry?.key ? <Kbd>{entry.key}</Kbd> : null}
          {target ? (
            <Button
              size="sm"
              variant="outline"
              disabled={isRemoving}
              aria-label={gt`Remove ${{ name }}`}
              onClick={() => onRemove(target)}
            >
              {gt({ context: "verb, removes a keybinding" })`Remove`}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function KeybindingIssuesSection({
  issues,
  isRemoving,
  onRemove,
}: {
  issues: ReadonlyArray<ServerConfigIssue>;
  isRemoving: boolean;
  onRemove: (target: ServerRemoveKeybindingInput) => void;
}) {
  const gt = useGT();
  if (issues.length === 0) return null;
  return (
    <SettingsSection
      id={KEYBINDING_ISSUES_ANCHOR_ID}
      icon={<TriangleAlertIcon aria-hidden className="size-4 text-warning" />}
      title={gt`Needs attention`}
      description={
        issues.some((issue) => issue.kind === "keybindings.invalid-entry")
          ? gt`Scient ignores these entries in keybindings.json until they are fixed or removed.`
          : undefined
      }
    >
      {issues.map((issue) => (
        <KeybindingIssueRow
          key={issue.kind === "keybindings.invalid-entry" ? issue.index : issue.kind}
          issue={issue}
          isRemoving={isRemoving}
          onRemove={onRemove}
        />
      ))}
    </SettingsSection>
  );
}

function KeybindingsList(props: KeybindingsListProps) {
  const {
    rows,
    showNewWindowShortcut,
    commandOptions,
    savingCommand,
    isAddingBinding,
    onCancelAdd,
    ...rowActions
  } = props;
  const gt = useGT();
  const m = useMessages();
  const newProps: NewKeybindingProps = {
    commandOptions,
    allRows: rowActions.allRows,
    variables: rowActions.variables,
    isSaving: savingCommand !== null,
    onSave: (input) => rowActions.onSave(input, true),
    onCancel: onCancelAdd,
  };
  // Settings search jumps to a command, so only its first row anchors.
  const anchorIds = keybindingAnchorIds(rows);
  return (
    <div>
      {isAddingBinding ? <NewKeybindingSettingsRow {...newProps} /> : null}
      {/* SCIENT-FORK:START — Native menu shortcuts are fixed and have no server binding. */}
      {showNewWindowShortcut ? (
        <SettingsSection id="keybindings-windows" title={gt`Application & windows`}>
          <SettingsRow
            id="keybinding-new-window"
            className={SHORTCUT_ROW_CLASS}
            title={gt`New Window`}
            description={gt`Open another Scient window. Also available from File → New Window.`}
            control={
              <div className="flex items-center gap-2">
                <Badge variant="secondary">
                  <T>Fixed shortcut</T>
                </Badge>
                <ShortcutKeys value="mod+alt+shift+n" />
              </div>
            }
          />
        </SettingsSection>
      ) : null}
      {/* SCIENT-FORK:END */}
      {groupKeybindingRows(rows).map((group) => (
        <SettingsSection key={group.id} id={`keybindings-${group.id}`} title={m(group.title)}>
          {group.rows.map((row) => (
            <KeybindingSettingsRow
              key={row.id}
              row={row}
              anchorId={anchorIds.get(row.id)}
              isSaving={savingCommand === row.command}
              {...rowActions}
            />
          ))}
        </SettingsSection>
      ))}
      {rows.length === 0 && !showNewWindowShortcut && !isAddingBinding ? (
        <div className="px-4 py-12 text-center text-sm text-muted-foreground">
          <T>No shortcuts match your search.</T>
        </div>
      ) : null}
    </div>
  );
}

/** Browser reservations are additional to OS and native-menu reservations. */
function BrowserKeybindingNotice() {
  const gt = useGT();
  const message = gt`The browser may claim some shortcuts first. The desktop app receives them all.`;
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          <Button size="icon-micro" variant="ghost-muted" aria-label={message}>
            <TriangleAlertIcon className="size-3.5 text-warning" />
          </Button>
        }
      />
      <TooltipPopup side="top" className="max-w-72">
        {message}
      </TooltipPopup>
    </Tooltip>
  );
}

function keybindingAnchorIds(rows: ReturnType<typeof buildKeybindingRows>) {
  const ids = new Map<string, string>();
  const seen = new Set<KeybindingCommand>();
  for (const row of rows) {
    if (seen.has(row.command)) continue;
    seen.add(row.command);
    ids.set(row.id, keybindingSearchAnchorId(row.command));
  }
  return ids;
}

// Cache rows in a separate hook so the compiler does not rebuild them per search keystroke.
function useKeybindingCatalog() {
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const serverKeybindings = useSettingsScope().environment?.serverConfig?.keybindings;
  const m = useMessages();
  const merged = mergeWithDefaultKeybindings(serverKeybindings ?? []);
  return {
    // SCIENT-FORK: authoring shortcuts check conflicts against the same merged catalog.
    keybindings: merged,
    commandOptions: buildKeybindingCommandOptions(merged, m),
    allRows: buildKeybindingRows(merged, navigator.platform, sendShortcut, m),
  };
}

export function KeybindingsSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const {
    scope,
    environment: primaryEnvironment,
    connectedEnvironments,
    configPending,
  } = useSettingsScope();
  const canOpenKeybindingsFile = useEnvironmentScope(
    primaryEnvironment?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const writableIds = useEnvironmentsWithScope(connectedEnvironments, AuthSettingsWriteScope);
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const canWriteSettings =
    !projectScoped &&
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((target) => writableIds.has(target.environmentId));
  const keybindingsConfigPath = primaryEnvironment?.serverConfig?.keybindingsConfigPath ?? null;
  const availableEditors = primaryEnvironment?.serverConfig?.availableEditors ?? [];
  const upsertKeybinding = useAtomCommand(serverEnvironment.upsertKeybinding, {
    reportFailure: false,
  });
  const removeKeybindingMutation = useAtomCommand(serverEnvironment.removeKeybinding, {
    reportFailure: false,
  });
  const openInPreferredEditor = useOpenInPreferredEditor(
    primaryEnvironment?.environmentId ?? null,
    availableEditors,
  );
  const [query, setQuery] = useState("");
  // The search-target context is provided by this panel's own page container,
  // so the jump target is read from the route hash here.
  const searchTargetId = useLocation({ select: (location) => location.hash.replace(/^#/, "") });
  const [selectedSection, setSelectedSection] = useState<KeybindingSection>(
    searchTargetId === "authoring" ? "math" : "general",
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [savingCommand, setSavingCommand] = useState<KeybindingCommand | null>(null);
  const [isRemovingIssue, setIsRemovingIssue] = useState(false);
  const [isAddingBinding, setIsAddingBinding] = useState(false);
  const [handledSearchTargetId, setHandledSearchTargetId] = useState(searchTargetId);

  if (searchTargetId !== handledSearchTargetId) {
    setHandledSearchTargetId(searchTargetId);
    if (searchTargetId.startsWith("keybinding-")) {
      setQuery("");
      setSelectedSection("general");
    } else if (searchTargetId === "authoring") {
      setQuery("");
      setSelectedSection("math");
    }
  }
  const whenVariables = buildWhenVariableOptions();
  const { commandOptions, allRows, keybindings } = useKeybindingCatalog();
  const rows = filterKeybindingRows(allRows, query, m);
  // SCIENT-FORK: Native menu accelerators cannot be changed by keybindings.json.
  const showNewWindowShortcut =
    isElectron &&
    "new window application windows fixed shortcut file mod+alt+shift+n".includes(
      query.trim().toLowerCase(),
    );

  const openKeybindingsFile = () => {
    if (
      !keybindingsConfigPath ||
      !primaryEnvironment ||
      !readEnvironmentScope(primaryEnvironment.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    void (async () => {
      const result = await openInPreferredEditor(keybindingsConfigPath);
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        title: gt`Unable to open keybindings file`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The keybindings file was not opened.`,
        type: "error",
      });
    })();
  };

  // Only the new keybinding row's own save closes it; saving another row keeps its draft.
  const saveKeybinding = (input: ServerUpsertKeybindingInput, closesNewRow = false) => {
    if (
      !primaryEnvironment ||
      !connectedEnvironments.every((target) =>
        readEnvironmentScope(target.environmentId, AuthSettingsWriteScope),
      )
    )
      return;
    setSavingCommand(input.command);
    const payload: ServerUpsertKeybindingInput = {
      command: input.command,
      key: input.key.trim(),
      ...(input.when?.trim() ? { when: input.when.trim() } : {}),
      ...(input.replace ? { replace: input.replace } : {}),
    };
    void (async () => {
      const results = await Promise.all(
        connectedEnvironments.map((target) =>
          upsertKeybinding({ environmentId: target.environmentId, input: payload }),
        ),
      );
      setSavingCommand(null);
      const failed = results.find((result) => result._tag === "Failure");
      if (!failed) {
        if (closesNewRow) setIsAddingBinding(false);
        return;
      }
      if (!isAtomCommandInterrupted(failed)) {
        const error = squashAtomCommandFailure(failed);
        toastManager.add({
          title: gt`Unable to save keybinding`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, m) ?? error.message)
              : gt`The keybinding was not saved.`,
          type: "error",
        });
      }
    })();
  };

  const removeFromEnvironments = async (
    targets: typeof connectedEnvironments,
    input: ServerRemoveKeybindingInput,
  ) => {
    const results = await Promise.all(
      targets.map((target) =>
        removeKeybindingMutation({ environmentId: target.environmentId, input }),
      ),
    );
    const failed = results.find((result) => result._tag === "Failure");
    if (failed?._tag !== "Failure" || isAtomCommandInterrupted(failed)) return;
    const error = squashAtomCommandFailure(failed);
    toastManager.add({
      title: gt`Unable to remove keybinding`,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`The keybinding was not removed.`,
      type: "error",
    });
  };

  const removeKeybinding = (row: KeybindingRow) => {
    if (
      !primaryEnvironment ||
      !connectedEnvironments.every((target) =>
        readEnvironmentScope(target.environmentId, AuthSettingsWriteScope),
      )
    )
      return;
    setSavingCommand(row.command);
    void removeFromEnvironments(connectedEnvironments, rowKeybindingTarget(row)).then(() =>
      setSavingCommand(null),
    );
  };

  // The list shows one environment's file, so only that file changes.
  const removeIssue = (target: ServerRemoveKeybindingInput) => {
    if (
      !primaryEnvironment ||
      !readEnvironmentScope(primaryEnvironment.environmentId, AuthSettingsWriteScope)
    )
      return;
    setIsRemovingIssue(true);
    void removeFromEnvironments([primaryEnvironment], target).then(() => setIsRemovingIssue(false));
  };

  const unassignKeybinding = (row: KeybindingRow) => {
    if (row.source !== "Default") return;
    saveKeybinding({
      command: row.command,
      key: row.key,
      when: "false",
      replace: rowKeybindingTarget(row),
    });
  };

  const resetKeybinding = (row: KeybindingRow) => {
    if (!row.defaultKey) return;
    saveKeybinding({
      command: row.command,
      key: row.defaultKey,
      when: row.defaultWhen.trim().length > 0 ? row.defaultWhen : undefined,
      replace: {
        command: row.command,
        key: row.key,
        ...(row.when.trim().length > 0 ? { when: row.when } : {}),
      },
    });
  };

  const cancelAdd = () => setIsAddingBinding(false);

  const authoringPreferences = useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const authoringCommands = getAuthoringCommands(authoringPreferences.preferences, isMacKeyboard());
  const authoringCounts = Object.fromEntries(
    (["markdown", "math", "pdf", "latex", "source", "table"] as const).map((scope) => [
      scope,
      authoringCommands.filter((command) => command.scope === scope).length,
    ]),
  ) as Record<KeyboardScope, number>;
  const listProps: KeybindingsListProps = {
    rows,
    showNewWindowShortcut,
    allRows,
    commandOptions,
    savingCommand,
    isAddingBinding,
    onCancelAdd: cancelAdd,
    variables: whenVariables,
    onSave: saveKeybinding,
    onReset: resetKeybinding,
    onUnassign: unassignKeybinding,
    onRemove: removeKeybinding,
  };

  return (
    <SettingsPageContainer>
      <KeybindingIssuesSection
        issues={primaryEnvironment?.serverConfig?.issues ?? []}
        isRemoving={isRemovingIssue || !canWriteSettings}
        onRemove={removeIssue}
      />
      <SettingsSection
        {...searchableSetting("keybindings")}
        variant="plain"
        headerAction={
          <div className="flex items-center gap-1.5">
            <KeybindingsSearchInput query={query} onChange={setQuery} inputRef={searchInputRef} />
            {selectedSection === "general" ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={!canWriteSettings}
                        onClick={() => setIsAddingBinding(true)}
                        aria-label={gt`Add keybinding`}
                      >
                        <PlusIcon />
                      </Button>
                    }
                  />
                  <TooltipPopup side="top">
                    <T>Add application keybinding</T>
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={!keybindingsConfigPath || !canOpenKeybindingsFile}
                        onClick={openKeybindingsFile}
                        aria-label={gt`Open keybindings.json`}
                      >
                        <FileJsonIcon />
                      </Button>
                    }
                  />
                  <TooltipPopup side="top">
                    <T>Open application keybindings file</T>
                  </TooltipPopup>
                </Tooltip>
              </>
            ) : null}
          </div>
        }
      >
        <SettingsSearchTarget id="authoring" className="px-3 sm:px-4">
          <SettingsSourceGroup activePanelId={`keybindings-${selectedSection}`}>
            <SettingsSourceStrip label={gt`Shortcut sections`}>
              {(
                [
                  {
                    id: "general" as const,
                    label: gt({ context: "keyboard shortcut section" })`General`,
                    detail: gt`${plural({ count: allRows.length + (isElectron ? 1 : 0) }, { one: part`${{ count: allRows.length + (isElectron ? 1 : 0) }} application shortcut`, other: part`${{ count: allRows.length + (isElectron ? 1 : 0) }} application shortcuts` })}`,
                    icon: <KeyboardIcon className="size-6 shrink-0" />,
                  },
                  {
                    id: "latex" as const,
                    label: gt({ context: "keyboard shortcut section for writing" })`Write`,
                    detail: gt`${plural({ count: authoringCounts.latex }, { one: part`${{ count: authoringCounts.latex }} command`, other: part`${{ count: authoringCounts.latex }} commands` })}`,
                    icon: <FileTextIcon className="size-6 shrink-0" />,
                  },
                  {
                    id: "table" as const,
                    label: gt({ context: "keyboard shortcut section" })`Tables`,
                    detail: gt`${plural({ count: authoringCounts.table }, { one: part`${{ count: authoringCounts.table }} command`, other: part`${{ count: authoringCounts.table }} commands` })}`,
                    icon: <FileIcon className="size-6 shrink-0" />,
                  },
                  {
                    id: "markdown" as const,
                    label: MARKDOWN_SECTION_NAME,
                    detail: gt`${plural({ count: authoringCounts.markdown }, { one: part`${{ count: authoringCounts.markdown }} command`, other: part`${{ count: authoringCounts.markdown }} commands` })}`,
                    icon: <FileTextIcon className="size-6 shrink-0" />,
                  },
                  {
                    id: "math" as const,
                    label: gt({ context: "keyboard shortcut section" })`Math`,
                    detail: gt`${plural({ count: authoringCounts.math }, { one: part`${{ count: authoringCounts.math }} command`, other: part`${{ count: authoringCounts.math }} commands` })}`,
                    icon: <SigmaIcon className="size-6 shrink-0" />,
                  },
                  {
                    id: "pdf" as const,
                    label: PDF_SECTION_NAME,
                    detail: gt`${plural({ count: authoringCounts.pdf }, { one: part`${{ count: authoringCounts.pdf }} command`, other: part`${{ count: authoringCounts.pdf }} commands` })}`,
                    icon: <FileIcon className="size-6 shrink-0" />,
                  },
                ] satisfies ReadonlyArray<{
                  id: KeybindingSection;
                  label: string;
                  detail: string;
                  icon: ReactNode;
                }>
              ).map((section, index) => (
                <SettingsSourceStripItem
                  key={section.id}
                  id={`keybindings-${section.id}-trigger`}
                  controls={`keybindings-${section.id}`}
                  expanded={selectedSection === section.id}
                  separated={index > 0}
                  label={section.label}
                  detail={section.detail}
                  icon={section.icon}
                  onToggle={() => {
                    setSelectedSection(section.id);
                    setIsAddingBinding(false);
                  }}
                />
              ))}
            </SettingsSourceStrip>
            <SettingsSourcePanel
              id={`keybindings-${selectedSection}`}
              aria-labelledby={`keybindings-${selectedSection}-trigger`}
            >
              {selectedSection === "general" ? (
                <>
                  {!isElectron ? <BrowserKeybindingNotice /> : null}
                  <div inert={!canWriteSettings}>
                    <KeybindingsList {...listProps} />
                  </div>
                </>
              ) : (
                <AuthoringKeybindingsSettings
                  key={selectedSection}
                  scope={selectedSection}
                  query={query}
                  appBindings={keybindings}
                />
              )}
            </SettingsSourcePanel>
          </SettingsSourceGroup>
        </SettingsSearchTarget>
      </SettingsSection>

      {/* SCIENT-FORK:START — notebook keys are fixed, so they are listed here, not bound. */}
      <NotebookShortcuts />
      {/* SCIENT-FORK:END */}

      {!canWriteSettings ? (
        <p className="text-xs text-muted-foreground">
          {projectScoped
            ? gt`Environment-wide setting. Select All projects to change it.`
            : configPending
              ? gt`Loading…`
              : connectedEnvironments.length === 0
                ? gt`Connect an environment to change keybindings.`
                : gt`This connection can view keybindings but cannot change them.`}
        </p>
      ) : null}
    </SettingsPageContainer>
  );
}
