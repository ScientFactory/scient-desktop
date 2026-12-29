import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, ClipboardPasteIcon, LoaderIcon } from "lucide-react";
import { useId, useRef } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";

export function ProviderAuthorizationCodeForm(props: {
  readonly authorizationCode: string;
  readonly disabled?: boolean;
  /** Replaces the default accessible name, for an answer that is not a sign-in code. */
  readonly inputLabel?: string;
  readonly placeholder?: string;
  readonly providerName: string;
  readonly responseKind?: "code" | "callback_url";
  /** The answer is a credential: do not show it as typed. */
  readonly secret?: boolean;
  readonly submitting?: boolean;
  readonly onAuthorizationCodeChange: (value: string) => void;
  readonly onPasteClick?: () => void;
  readonly onPasteText?: (text: string) => void;
  readonly invalid?: boolean;
  readonly onSubmit: () => void;
}) {
  const gt = useGT();
  const field = useRef<HTMLInputElement>(null);
  const empty = !props.authorizationCode.trim();
  const Control = props.onPasteClick ? InputGroupInput : "input";
  const control = (
    <Control
      ref={field}
      aria-label={
        props.inputLabel ??
        (props.responseKind === "callback_url"
          ? gt`${{ provider: props.providerName }} sign-in redirect URL`
          : gt`${{ provider: props.providerName }} one-time authorization code`)
      }
      aria-invalid={props.invalid}
      onPaste={
        props.onPasteText
          ? (event) => {
              // A sign-in response is a single value, independent of the cursor position.
              event.preventDefault();
              if (!props.disabled) props.onPasteText?.(event.clipboardData.getData("text/plain"));
            }
          : undefined
      }
      autoCapitalize="none"
      autoComplete="off"
      className={
        props.onPasteClick
          ? undefined
          : "h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-placeholder focus-visible:border-ring disabled:opacity-64"
      }
      disabled={props.disabled}
      onChange={(event) => props.onAuthorizationCodeChange(event.currentTarget.value)}
      placeholder={
        props.placeholder ??
        (props.responseKind === "callback_url"
          ? gt`Paste the full redirect URL`
          : gt`Paste authorization code`)
      }
      spellCheck={false}
      type={props.secret ? "password" : "text"}
      value={props.authorizationCode}
    />
  );
  const pasteLabel = gt`Paste`;
  return (
    <form
      className={
        props.onPasteClick
          ? "flex w-full flex-wrap items-center justify-end gap-2"
          : "flex w-full items-center gap-2"
      }
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.onPasteClick ? (
        <InputGroup className="min-w-[min(100%,9rem)] flex-1" size="lg">
          {control}
          {empty && (
            <InputGroupAddon align="inline-end">
              <Button
                aria-label={pasteLabel}
                title={pasteLabel}
                disabled={props.disabled || props.submitting}
                size="icon-sm"
                type="button"
                variant="ghost-muted"
                onClick={() => {
                  field.current?.focus();
                  props.onPasteClick?.();
                }}
              >
                <ClipboardPasteIcon aria-hidden />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
      ) : (
        control
      )}
      <Button
        disabled={props.disabled || props.submitting || props.invalid || empty}
        size="sm"
        type="submit"
        variant="outline"
      >
        {props.submitting ? <LoaderIcon className="animate-spin" /> : null}
        {props.onPasteClick ? <T>Continue</T> : <T>Submit</T>}
      </Button>
    </form>
  );
}

export function ProviderAuthorizationCodeDisclosure(props: {
  readonly authorizationCode: string;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly providerName: string;
  readonly responseKind?: "code" | "callback_url";
  readonly submitting?: boolean;
  readonly onAuthorizationCodeChange: (value: string) => void;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onSubmit: () => void;
}) {
  const formId = useId();
  const gt = useGT();

  return (
    <div className="w-full space-y-2 in-[[data-model-picker-content=true]]:max-w-64">
      <Button
        aria-controls={formId}
        aria-expanded={props.expanded}
        className="in-[[data-model-picker-content=true]]:mx-auto"
        disabled={props.disabled}
        onClick={() => props.onExpandedChange(!props.expanded)}
        size="sm"
        type="button"
        variant="ghost-muted"
      >
        {props.expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
        {props.responseKind === "callback_url"
          ? gt`Signing in on another computer?`
          : gt`Have a sign-in code?`}
      </Button>
      {props.expanded ? (
        <div className="space-y-2" id={formId}>
          {props.responseKind === "callback_url" ? (
            <p className="text-muted-foreground text-xs">
              <T>If Google redirects to an unreachable localhost page, paste its full URL here.</T>
            </p>
          ) : null}
          <ProviderAuthorizationCodeForm
            authorizationCode={props.authorizationCode}
            disabled={props.disabled ?? false}
            onAuthorizationCodeChange={props.onAuthorizationCodeChange}
            onSubmit={props.onSubmit}
            placeholder={
              props.responseKind === "callback_url"
                ? gt`Paste the full redirect URL`
                : gt`Paste sign-in code`
            }
            providerName={props.providerName}
            responseKind={props.responseKind ?? "code"}
            submitting={props.submitting ?? false}
          />
        </div>
      ) : null}
    </div>
  );
}
