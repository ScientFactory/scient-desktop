import type {
  OrchestrationV2ProviderGoal,
  OrchestrationV2ProviderLoop,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  presentProviderGoal,
  providerGoalControls,
} from "@t3tools/client-runtime/state/thread-execution";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ListChecksIcon, RepeatIcon, TargetIcon, XIcon } from "lucide-react";
import { memo } from "react";

import { formatUpcomingTimestamp } from "../../timestampFormat";

import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

/** A composer mode: the next message sets a goal or asks for a plan. */
export type ComposerMode = "goal" | "plan";

/** What the thread knows about its goal and plan mode, from ChatView. */
export interface ComposerModeChipsThreadState {
  readonly goal: OrchestrationV2ProviderGoal | null;
  readonly planMode: boolean;
  /** The loop the agent runs: a prompt it sends itself again after each reply. */
  readonly loop: OrchestrationV2ProviderLoop | null;
  readonly timestampFormat: TimestampFormat;
  /** The thread's provider driver, which decides the goal controls the server accepts. */
  readonly driver: ProviderDriverKind | null;
  /** Sends a goal or plan command as its own turn; absent before the thread exists. */
  readonly onSendCommand: ((text: string, failureMessage: string) => Promise<void>) | undefined;
}

const MODE_COMMANDS: Record<ComposerMode, string> = { goal: "/goal", plan: "/plan" };

/** `text` as the command the mode sends; text that is empty or already a command is left alone. */
export function composerModePrompt(mode: ComposerMode, text: string): string {
  const trimmed = text.trimStart();
  if (trimmed === "" || trimmed.startsWith("/")) return text;
  return `${MODE_COMMANDS[mode]} ${trimmed}`;
}

/** `msg()` strings: resolve them with `useMessages()` where they show. */
export const COMPOSER_MODE_PLACEHOLDERS: Record<ComposerMode, string> = {
  goal: msg("Describe the goal. The agent keeps working until it is done."),
  plan: msg("Describe what to plan. Nothing changes until you approve the plan."),
};

/** Short state for the chip; the full title stays on the goal row in the conversation. */
function goalChipLabel(
  goal: OrchestrationV2ProviderGoal,
  working: boolean,
  gt: ReturnType<typeof useGT>,
): string {
  switch (goal.status) {
    case "active":
      return working ? gt`Goal · running` : gt`Goal set`;
    case "paused":
      return gt`Goal paused`;
    case "complete":
      return gt`Goal done`;
    default:
      return gt`Goal stopped`;
  }
}

/** What is left of the loop; a loop with no count shows only its name. */
function loopChipLabel(loop: OrchestrationV2ProviderLoop, gt: ReturnType<typeof useGT>): string {
  if (loop.remaining === undefined) return gt`Loop`;
  if (loop.remaining === 0) return gt`Loop · last repeat`;
  return gt`Loop · ${{ remaining: loop.remaining }} left`;
}

export const ComposerModeChips = memo(function ComposerModeChips(props: {
  size?: ComposerControlSize;
  hidden?: boolean;
  supportsGoal: boolean;
  supportsPlan: boolean;
  /** The mode the next message is sent in, if any. */
  mode: ComposerMode | null;
  onModeChange: (mode: ComposerMode | null) => void;
  goal: OrchestrationV2ProviderGoal | null;
  working: boolean;
  /** The agent is planning: it changes nothing until a plan is approved. */
  planMode: boolean;
  /** The loop the agent runs; it shows only while the thread works, since a loop lives in its turn. */
  loop: OrchestrationV2ProviderLoop | null;
  timestampFormat: TimestampFormat;
  /** Stops the running turn, which ends the loop. */
  onEndLoop: () => void;
  /** The thread's provider driver, which decides the goal controls the server accepts. */
  driver: ProviderDriverKind | null;
  /** Sends a goal or plan command as its own turn; absent before the thread exists. */
  onSendCommand: ((text: string, failureMessage: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  // Small chips: they sit beside the attach button, not with the model picker.
  const size = props.size ?? "xs";
  const composerMenuProps = useComposerMenuProps();
  const [goalMenuOpen, setGoalMenuOpen] = useComposerMenuState(props.hidden);
  const [planMenuOpen, setPlanMenuOpen] = useComposerMenuState(props.hidden);
  const [loopMenuOpen, setLoopMenuOpen] = useComposerMenuState(props.hidden);
  const goal = props.goal;
  const goalControls =
    goal === null
      ? null
      : providerGoalControls({ goal, driver: props.driver, busy: props.working });
  const onSendCommand = props.onSendCommand;

  // As tall as the attach button beside them, with the small label and icon.
  const chipClassName = "sm:h-7";
  const modeChip = (mode: ComposerMode, label: string, icon: typeof TargetIcon) => (
    <ComposerControl
      size={size}
      className={chipClassName}
      aria-pressed
      aria-label={
        mode === "goal"
          ? gt`${{ label }}: your next message is sent as a goal. Click to cancel.`
          : gt`${{ label }}: your next message is sent as a plan. Click to cancel.`
      }
      onClick={() => props.onModeChange(null)}
    >
      <ComposerControlIcon icon={icon} size={size} />
      <span data-composer-control-label className="max-sm:sr-only">
        {label}
      </span>
      <XIcon aria-hidden="true" className="size-3 opacity-70" />
    </ComposerControl>
  );

  // A chip shows only while it means something: a mode picked from the / menu, a goal still
  // being worked on, or plan mode on in the agent.
  const goalChip = !props.supportsGoal ? null : props.mode === "goal" ? (
    modeChip("goal", goal === null ? gt`Goal` : gt`New goal`, TargetIcon)
  ) : goal === null || goal.status === "complete" || onSendCommand === undefined ? null : (
    <Menu open={goalMenuOpen} onOpenChange={setGoalMenuOpen}>
      <MenuTrigger
        render={
          <ComposerControl
            size={size}
            className={chipClassName}
            aria-pressed={goal.status === "active"}
            aria-label={`${presentProviderGoal(goal, props.working, messages, locale).title}: ${goal.objective}`}
          />
        }
      >
        <ComposerControlIcon icon={TargetIcon} size={size} />
        <span data-composer-control-label className="max-sm:sr-only">
          {goalChipLabel(goal, props.working, gt)}
        </span>
      </MenuTrigger>
      <MenuPopup align="start" className="max-w-80" {...composerMenuProps}>
        <div className="px-2 py-1.5 text-muted-foreground text-xs">{goal.objective}</div>
        <MenuSeparator />
        {goalControls?.canResume ? (
          <MenuItem onClick={() => void onSendCommand("/goal resume", gt`Failed to resume goal.`)}>
            <T>Resume goal</T>
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => props.onModeChange("goal")}>
          <T>Set a new goal</T>
        </MenuItem>
        {goalControls?.canClear ? (
          <MenuItem onClick={() => void onSendCommand("/goal clear", gt`Failed to clear goal.`)}>
            <T>Clear goal</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );

  const planChip = !props.supportsPlan ? null : props.mode === "plan" ? (
    modeChip("plan", gt({ context: "noun, composer mode chip" })`Plan`, ListChecksIcon)
  ) : !props.planMode || onSendCommand === undefined ? null : (
    <Menu open={planMenuOpen} onOpenChange={setPlanMenuOpen}>
      <MenuTrigger
        render={
          <ComposerControl
            size={size}
            className={chipClassName}
            aria-pressed
            aria-label={gt`Planning: the agent changes nothing until you approve a plan`}
          />
        }
      >
        <ComposerControlIcon icon={ListChecksIcon} size={size} />
        <span data-composer-control-label className="max-sm:sr-only">
          <T>Planning</T>
        </span>
      </MenuTrigger>
      <MenuPopup align="start" {...composerMenuProps}>
        <MenuItem onClick={() => void onSendCommand("/plan off", gt`Failed to leave plan mode.`)}>
          <T>Leave plan mode</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );

  const loop = props.working ? props.loop : null;
  const loopEndsAt =
    loop?.endsAt === undefined
      ? ""
      : formatUpcomingTimestamp(loop.endsAt, props.timestampFormat, undefined, undefined, messages);
  const loopChip =
    loop === null ? null : (
      <Menu open={loopMenuOpen} onOpenChange={setLoopMenuOpen}>
        <MenuTrigger
          render={
            <ComposerControl
              size={size}
              className={chipClassName}
              aria-pressed
              aria-label={gt`Loop: the agent sends itself the prompt again after each reply`}
            />
          }
        >
          <ComposerControlIcon icon={RepeatIcon} size={size} />
          <span data-composer-control-label className="max-sm:sr-only">
            {loopChipLabel(loop, gt)}
          </span>
        </MenuTrigger>
        <MenuPopup align="start" className="max-w-80" {...composerMenuProps}>
          {loopEndsAt === "" && loop.condition === undefined ? null : (
            <>
              <div className="flex flex-col gap-1 px-2 py-1.5 text-muted-foreground text-xs">
                {loopEndsAt === "" ? null : (
                  <span>
                    <T>
                      Repeats until <Var>{loopEndsAt}</Var>
                    </T>
                  </span>
                )}
                {loop.condition === undefined ? null : (
                  <span className="break-words">
                    {loop.condition.until ? (
                      <T>
                        Stops once{" "}
                        <code>
                          <Var>{loop.condition.command}</Var>
                        </code>{" "}
                        succeeds
                      </T>
                    ) : (
                      <T>
                        Stops once{" "}
                        <code>
                          <Var>{loop.condition.command}</Var>
                        </code>{" "}
                        fails
                      </T>
                    )}
                  </span>
                )}
              </div>
              <MenuSeparator />
            </>
          )}
          <MenuItem onClick={props.onEndLoop}>
            <T>End loop</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    );

  if (goalChip === null && planChip === null && loopChip === null) return null;
  return (
    <div data-composer-mode-chips className="flex shrink-0 items-center gap-0.5">
      {goalChip}
      {planChip}
      {loopChip}
    </div>
  );
});
