import { useGT } from "gt-react";
import { use, type ComponentPropsWithRef, type MouseEventHandler, type Ref } from "react";
import { CitationActionBar } from "~/scient/chat/CitationActionBar";
import { HiddenThreadContext } from "./backgroundThread";

// SCIENT-FORK: T3's menu for a selection inside an HTML preview, drawn as Scient's selection bar.
export function AssistantSelectionMenu({
  ref,
  className,
  onBlur,
  onKeyUp,
  citeButtonRef,
  tooLong,
  onCite,
  onAskInSideChat,
  dismiss,
}: Pick<ComponentPropsWithRef<"div">, "className" | "onBlur" | "onKeyUp"> & {
  ref: Ref<HTMLDivElement>;
  citeButtonRef?: Ref<HTMLButtonElement>;
  tooLong: boolean;
  onCite: MouseEventHandler<HTMLButtonElement> | undefined;
  onAskInSideChat: (() => void) | undefined;
  dismiss: () => void;
}) {
  const hiddenThread = use(HiddenThreadContext);
  const gt = useGT();
  return (
    <CitationActionBar
      ref={ref}
      {...(className === undefined ? {} : { className })}
      tabIndex={-1}
      onBlur={onBlur}
      onKeyUp={onKeyUp}
      data-assistant-selection-menu=""
      askInChatRef={citeButtonRef}
      assistantCiteAction={hiddenThread ? undefined : tooLong ? "disabled" : "enabled"}
      {...(tooLong
        ? {
            label: gt`Shorten selection`,
            accessibleLabel: gt`Selection is too long to cite`,
            disabled: true,
          }
        : {})}
      onAskInChat={onCite}
      onAskInSideChat={tooLong ? undefined : onAskInSideChat}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    />
  );
}
