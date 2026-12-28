import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useFocusOnOpen } from "../writing/menuCommand";
import { AuthoringKeybindingsSettings } from "./AuthoringKeybindingsSettings";
import type { KeyboardScope } from "./catalog";

/** The editor opens the same settings component without navigating away from the document. */
export function WritingShortcutsDialog({
  open,
  onOpenChange,
  initialScope = "writing",
  environmentId,
  onLeave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Returns focus itself, in the task that closes the dialog; `outside` when a press elsewhere closed it. */
  onLeave?: (outside: boolean) => void;
  initialScope?: KeyboardScope | "writing";
  environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const primaryId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId ?? primaryId);
  const appBindings = mergeWithDefaultKeybindings(environment?.serverConfig?.keybindings ?? []);
  const [scope, setScope] = useState<KeyboardScope | "writing">(initialScope);
  const [query, setQuery] = useState("");
  // In the opening command's task, so the next keys type into the search.
  const [, searchRef] = useFocusOnOpen<HTMLInputElement>(open && !!onLeave);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        onOpenChange(next);
        if (!next) onLeave?.(details.reason === "outside-press" || details.reason === "focus-out");
      }}
    >
      <DialogPopup
        className="max-w-4xl"
        data-keybinding-capture=""
        {...(onLeave ? { initialFocus: false, finalFocus: false } : {})}
      >
        <DialogHeader>
          <DialogTitle>
            <T>Writing shortcuts</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center gap-3 py-3">
            <Select
              value={scope}
              onValueChange={(value) => {
                if (value) setScope(value as KeyboardScope | "writing");
              }}
            >
              <SelectTrigger aria-label={gt`Shortcut section`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(
                  [
                    ["writing", msg("All writing shortcuts")],
                    ["latex", msg({ context: "shortcut section for writing documents" })`Write`],
                    ["math", msg("Math")],
                    ["table", msg("Tables")],
                    ["markdown", "Markdown"],
                    ["pdf", "PDF"],
                  ] as const
                ).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {m(label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              ref={onLeave ? searchRef : undefined}
              aria-label={gt`Search shortcuts`}
              placeholder={gt`Search actions, LaTeX commands or keys`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="max-h-[65vh] overflow-y-auto">
            <AuthoringKeybindingsSettings scope={scope} query={query} appBindings={appBindings} />
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
