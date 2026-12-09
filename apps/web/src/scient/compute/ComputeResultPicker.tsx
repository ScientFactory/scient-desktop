import { useGT } from "gt-react";
import { ChevronDown } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "~/components/ui/menu";
import { useClientSettings } from "~/hooks/useSettings";
import { formatTimestamp } from "~/timestampFormat";
import { ownDirectionProps } from "~/scient/bidi/interfaceDirection";
import { useComputeContextStore, type ComputeContextId } from "./computeContextStore";
import { useComputeFilePresentationStore } from "./computeFilePresentationStore";

/** Session feed or a MATLAB run; Run fresh runs already appear in the feed. */
export function ComputeResultPicker({ contextId }: { readonly contextId: ComputeContextId }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const batches = useComputeContextStore(
    useShallow((state) =>
      Object.values(state.bindings).filter(
        (binding) => binding.parentContextId === contextId && binding.batchRunId !== undefined,
      ),
    ),
  );
  const selected = useComputeFilePresentationStore(
    (state) => state.presentations[contextId]?.resultsContextId ?? contextId,
  );
  if (batches.length === 0) return null;
  const choices = [
    { contextId, label: gt({ context: "the session's own results" })`Session` },
    ...batches.map((binding, index) => ({
      contextId: binding.contextId,
      label:
        binding.startedAt === undefined
          ? gt({ context: "noun, one batch run" })`Run ${{ number: index + 1 }}`
          : formatTimestamp(binding.startedAt, timestampFormat),
    })),
  ];
  const selectedLabel =
    choices.find((choice) => choice.contextId === selected)?.label ??
    gt({ context: "the session's own results" })`Session`;
  // A run's host-locale start time keeps its own order in a right-to-left interface.
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="max-w-40"
            aria-label={gt`Choose results`}
          >
            <span className="truncate" {...ownDirectionProps(selectedLabel)}>
              {selectedLabel}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        }
      />
      <MenuPopup align="start" className="max-h-64 overflow-y-auto">
        <MenuRadioGroup
          value={selected}
          onValueChange={(value) => {
            const choice = choices.find((candidate) => candidate.contextId === value);
            if (choice)
              useComputeFilePresentationStore
                .getState()
                .setResultsContext(
                  contextId,
                  choice.contextId === contextId ? null : choice.contextId,
                );
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.contextId} value={choice.contextId}>
              <span {...ownDirectionProps(choice.label)}>{choice.label}</span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
