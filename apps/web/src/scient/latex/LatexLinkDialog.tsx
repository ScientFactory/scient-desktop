import { useState, type RefObject } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTitle } from "~/components/ui/popover";
import { T, useGT } from "gt-react";
import { useFocusOnOpen } from "../writing/menuCommand";
import { latexLinkAddress } from "./latexLinkTarget";
import { latexProseField } from "./latexProseInput";

export function LatexLinkDialog(props: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  fallbackAnchor: RefObject<HTMLElement | null>;
  text: string;
  onClose: (restoreFocus: boolean) => void;
  onClosed: () => void;
  onInsert: (text: string, url: string) => void;
}) {
  const gt = useGT();
  // In the opening command's task, so the next keys type into the address.
  const [, addressRef] = useFocusOnOpen<HTMLInputElement>(props.open);
  const [text, setText] = useState(props.text);
  const [url, setUrl] = useState("");
  const valid = latexLinkAddress(url, true) !== null;
  return (
    <Popover
      modal={false}
      open={props.open}
      onOpenChange={(open, details) => {
        if (!open)
          props.onClose(details.reason !== "outside-press" && details.reason !== "focus-out");
      }}
      onOpenChangeComplete={(open) => {
        if (!open) props.onClosed();
      }}
    >
      <PopoverPopup
        anchor={() => props.anchor.current ?? props.fallbackAnchor.current}
        align="start"
        width="sm"
        padding="tight"
        keepMounted
        initialFocus={false}
        finalFocus={false}
        data-dock-command-scope="latex"
        data-keybinding-capture=""
      >
        <div className="grid gap-2">
          <PopoverTitle size="compact">
            <T>Insert link</T>
          </PopoverTitle>
          <form
            className="grid gap-2"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) props.onInsert(text || url.trim(), url.trim());
            }}
          >
            <label className="grid gap-1 text-xs">
              <T context="link text field">Text</T>
              <Input
                ref={latexProseField}
                aria-label={gt`Link text`}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-xs">
              <T context="link URL">Address</T>
              <Input
                ref={addressRef}
                aria-label={gt`Link destination`}
                type="url"
                placeholder="https://"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button size="xs" type="button" variant="outline" onClick={() => props.onClose(true)}>
                <T>Cancel</T>
              </Button>
              <Button size="xs" type="submit" disabled={!valid}>
                <T>Insert link</T>
              </Button>
            </div>
          </form>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
