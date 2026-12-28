import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UsageAccountingSourceId } from "@t3tools/contracts/usageAccountingSourceId";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, InfoIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const OPENROUTER_MANAGEMENT_KEYS_URL = "https://openrouter.ai/settings/management-keys";

export function AddUsageAccountingSourceDialog({
  open,
  onOpenChange,
  environmentId,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
}) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const gt = useGT();
  const [managementKey, setManagementKey] = useState("");
  const canSave = managementKey.trim().length > 0;

  const save = () => {
    if (!canSave) return;
    const id = UsageAccountingSourceId.make(`openrouter-${Date.now().toString(36)}`);
    updateSettings({
      usageAccountingSources: {
        [id]: {
          kind: "openrouter",
          managementKey: managementKey.trim(),
          enabled: true,
        },
      },
    });
    setManagementKey("");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Add OpenRouter billing</T>
          </DialogTitle>
          <DialogDescription>
            <T>Use a management key to import spend, tokens, and model usage.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <div className="flex items-center gap-1">
                <Label htmlFor="usage-accounting-key">
                  <T>Management key</T>
                </Label>
                <Tooltip>
                  <TooltipTrigger
                    delay={200}
                    render={
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={gt`About OpenRouter management keys`}
                      >
                        <InfoIcon className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="top" className="max-w-72">
                    <T>
                      A management key is an administrative credential. Scient stores it on this
                      device and uses it only for read-only billing requests.
                    </T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <Input
                id="usage-accounting-key"
                type="password"
                autoComplete="off"
                value={managementKey}
                onChange={(event) => setManagementKey(event.target.value)}
                autoFocus
              />
              <a
                aria-label={gt`Create a management key in OpenRouter (opens in browser)`}
                className="inline-flex w-fit items-center gap-1 text-xs text-foreground/80 underline decoration-border underline-offset-2 transition-colors hover:text-foreground"
                href={OPENROUTER_MANAGEMENT_KEYS_URL}
                rel="noreferrer noopener"
                target="_blank"
              >
                <T>Create a management key in OpenRouter</T>
                <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
              </a>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            <span className="text-[15px]">
              <T>Cancel</T>
            </span>
          </Button>
          <Button size="sm" onClick={save} disabled={!canSave}>
            <span className="text-[15px]">
              <T>Add billing</T>
            </span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
