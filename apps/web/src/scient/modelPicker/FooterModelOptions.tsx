import {
  selectableProviderOptionChoices,
  serviceTierSpeed,
} from "@t3tools/client-runtime/model-traits";
import { T, useGT } from "gt-react";
import { ChevronUpIcon, EllipsisIcon, WorkflowIcon } from "lucide-react";

import { splitSpeed } from "~/components/chat/ComposerModelEffort";
import { composerFloatingLayerProps } from "~/components/chat/composerEventScope";
import { FastBolt } from "~/components/chat/EffortGlyph";
import { type TraitsSelectionInput, useTraitsSelection } from "~/components/chat/TraitsPicker";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

const FOOTER_SEGMENT =
  "flex h-6 cursor-pointer items-center justify-center gap-1 px-2 text-muted-foreground text-xs outline-none first:rounded-s-md last:rounded-e-md hover:text-foreground data-checked:bg-input/72 data-checked:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:data-checked:outline-2 forced-colors:data-checked:outline-solid forced-colors:data-checked:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:data-checked:focus-visible:outline-4 forced-colors:data-checked:focus-visible:outline-double forced-colors:data-checked:focus-visible:-outline-offset-4";

function SpeedLabel(props: { label: string; speed: "fast" | "ultrafast" | null | undefined }) {
  const { speed } = props;
  return (
    <>
      {speed ? <FastBolt ultra={speed === "ultrafast"} /> : null}
      {props.label}
    </>
  );
}

function SpeedSegment(props: {
  value: string;
  label: string;
  speed: "fast" | "ultrafast" | null | undefined;
  description?: string | undefined;
}) {
  const content = <SpeedLabel label={props.label} speed={props.speed} />;
  if (!props.description) return <Toggle value={props.value}>{content}</Toggle>;
  return (
    <SharedTooltipTrigger render={<Toggle value={props.value} />} label={props.description}>
      {content}
    </SharedTooltipTrigger>
  );
}

/**
 * The speed and Ultracode choices in the model picker's footer: side by side where the picker is
 * wide enough, one "More" menu where it is not.
 */
export function FooterModelOptions(props: { traits: TraitsSelectionInput }) {
  const gt = useGT();
  const traits = useTraitsSelection(props.traits);
  const { speedSelect, fastToggle, ultracodeToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (traits.modelIsUnavailable) return null;
  const choices: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly speed: "fast" | "ultrafast" | null;
    readonly description?: string | undefined;
  }> = speedSelect
    ? selectableProviderOptionChoices(speedSelect).map((option) => ({
        ...option,
        speed: serviceTierSpeed(option),
      }))
    : fastToggle
      ? [
          {
            id: "false",
            label: gt({ context: "response speed" })`Standard`,
            speed: null,
          },
          { id: "true", label: gt({ context: "response speed" })`Fast`, speed: "fast" },
        ]
      : [];
  const speedLabel =
    speedSelect?.label ??
    fastToggle?.label ??
    gt({ context: "heading for response speed options" })`Speed`;
  const selected = speedSelect
    ? traits.selectValue(speedSelect)
    : String(fastToggle?.currentValue === true);
  const current = choices.find((choice) => choice.id === selected);
  const changeSpeed = (value: string) => {
    if (value === selected) return;
    if (speedSelect) traits.changeSelect(speedSelect, value);
    else if (fastToggle) traits.changeBoolean(fastToggle.id, value === "true");
  };
  const ultracodeOn = ultracodeToggle?.currentValue === true;
  const speedChoices = (
    <MenuRadioGroup aria-label={speedLabel} value={selected} onValueChange={changeSpeed}>
      <MenuGroupLabel>{speedLabel}</MenuGroupLabel>
      {choices.map((choice) => (
        <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
          <span className="flex flex-col">
            <span className="flex items-center gap-1">
              <SpeedLabel label={choice.label} speed={choice.speed} />
            </span>
            {choice.description ? (
              <span className="text-muted-foreground text-xs">{choice.description}</span>
            ) : null}
          </span>
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
  const segmented = choices.length === 2 && !ultracodeToggle;
  return (
    <>
      {choices.length > 0 ? (
        <>
          {segmented ? (
            <div className="hidden shrink-0 @min-[26.5rem]/model-picker-footer:flex">
              <ToggleGroup
                aria-label={speedLabel}
                variant="segmented"
                size="segmented-compact"
                value={[selected]}
                onValueChange={(next) => {
                  if (next[0] !== undefined) changeSpeed(next[0]);
                }}
              >
                {choices.map((choice) => (
                  <SpeedSegment
                    key={choice.id}
                    value={choice.id}
                    label={choice.label}
                    speed={choice.speed}
                    description={choice.description}
                  />
                ))}
              </ToggleGroup>
            </div>
          ) : null}
          <div
            className={cn(
              "shrink-0 @max-[26.5rem]/model-picker-footer:hidden",
              segmented && "@min-[26.5rem]/model-picker-footer:hidden",
            )}
          >
            <Menu modal={false}>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`${{ setting: speedLabel }}: ${{ value: current?.label ?? selected }}`}
                    className={cn(FOOTER_SEGMENT, "rounded-md bg-input/40")}
                  />
                }
              >
                <SpeedLabel label={current?.label ?? speedLabel} speed={current?.speed} />
                <ChevronUpIcon aria-hidden="true" className="size-3" />
              </MenuTrigger>
              <MenuPopup
                side="top"
                align="end"
                data-model-picker-option-menu
                {...composerFloatingLayerProps}
              >
                {speedChoices}
              </MenuPopup>
            </Menu>
          </div>
        </>
      ) : null}
      {ultracodeToggle ? (
        <div className="shrink-0 rounded-lg bg-input/40 p-0.5 @max-[26.5rem]/model-picker-footer:hidden">
          <button
            type="button"
            aria-pressed={ultracodeOn}
            data-checked={ultracodeOn || undefined}
            className={FOOTER_SEGMENT}
            onClick={() => traits.changeBoolean(ultracodeToggle.id, !ultracodeOn)}
          >
            <WorkflowIcon aria-hidden="true" className="size-3" />
            {ultracodeToggle.label}
          </button>
        </div>
      ) : null}
      {choices.length > 0 || ultracodeToggle ? (
        <div className="shrink-0 @min-[26.5rem]/model-picker-footer:hidden">
          <Menu modal={false}>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={
                    ultracodeOn ? gt`More model options, Ultracode on` : gt`More model options`
                  }
                  className={cn(FOOTER_SEGMENT, "rounded-md bg-input/40")}
                />
              }
            >
              <EllipsisIcon aria-hidden="true" className="size-3" />
              <T context="button that shows more model options">More</T>
              {ultracodeOn ? <WorkflowIcon aria-hidden="true" className="size-3" /> : null}
            </MenuTrigger>
            <MenuPopup
              side="top"
              align="end"
              data-model-picker-option-menu
              {...composerFloatingLayerProps}
            >
              {choices.length > 0 ? speedChoices : null}
              {ultracodeToggle ? (
                <>
                  {choices.length > 0 ? <MenuSeparator /> : null}
                  <MenuCheckboxItem
                    closeOnClick
                    checked={ultracodeOn}
                    onCheckedChange={(checked) => traits.changeBoolean(ultracodeToggle.id, checked)}
                  >
                    {ultracodeToggle.label}
                  </MenuCheckboxItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </>
  );
}
